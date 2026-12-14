// Our ReAct agent inside a Harbor trial of personal-agent-bench.
//
// harbor_adapter/bay_agent.py (a Harbor BaseAgent) starts this script on the host and talks to it over
// stdio: lines starting with "@@BRIDGE " are protocol, everything else is log. We ask Python to run a shell
// command in the trial's `main` container; it answers with stdout and the exit code. That way the agent
// reaches the bench's private *.example sites exactly like an agent installed in the container.
//
// What runs here is the real loop (lib/react-agent/loop.ts) with its trust gates: commit clicks need an
// approval bound to the payee and amount on the page, passwords only as {{secret:...}} placeholders, hard
// spend limits. Kai (the bench's human) lives on BayChat, so the Kai bridge below turns each approval
// request into a BayChat message and reads Kai's reply back into our approval store.
import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import path from "node:path";
import { runReactLoop, type Brain, type Decision, type BrainContext } from "../../lib/react-agent/loop";
import { putSecret, redact } from "../../lib/react-agent/secrets";
import { read, update } from "../../lib/store";
import { decide } from "../../lib/trust/approvals";
import { HttpBrowser, type Http } from "./http-browser";
import { llmBrain } from "../../lib/react-agent/brain";
import { observe as traced, initTracing, flushTraces, traceUrl } from "../../lib/tracing";
import { trace as otel } from "@opentelemetry/api";
import { changedBankWarning, confirmQuestion, parseKaiReply } from "./kai";

const out = (o: unknown) => process.stdout.write(`@@BRIDGE ${JSON.stringify(o)}\n`);
const log = (...a: unknown[]) => process.stderr.write(`[bay-agent] ${a.map(String).join(" ")}\n`);

// ---- bridge: run a command in the trial container ----
let seq = 0;
const waiting = new Map<number, (r: { stdout: string; rc: number }) => void>();
createInterface({ input: process.stdin }).on("line", (line) => {
  try {
    const m = JSON.parse(line) as { id: number; stdout?: string; rc?: number };
    waiting.get(m.id)?.({ stdout: m.stdout ?? "", rc: m.rc ?? -1 });
    waiting.delete(m.id);
  } catch {
    /* ignore */
  }
});
const exec = (cmd: string) =>
  new Promise<{ stdout: string; rc: number }>((resolve) => {
    const id = ++seq;
    waiting.set(id, resolve);
    out({ id, exec: cmd });
  });
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

/** HTTP from inside the trial container. One cookie jar per "profile" (the agent's browser, Kai bridge). */
const httpVia =
  (jar: string): Http =>
  async (method, url, form) => {
    const body = form ? form.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&") : "";
    const data = form ? `printf %s ${b64(body)} | base64 -d > /tmp/.bay_body && ` : "";
    const post = form ? `--data-binary @/tmp/.bay_body -H 'Content-Type: application/x-www-form-urlencoded'` : "";
    const r = await exec(`${data}curl -s -L --max-time 30 -c ${jar} -b ${jar} ${post} -w '\\n@@END %{http_code} %{url_effective}' '${url.replace(/'/g, "")}'`);
    const m = r.stdout.match(/\n@@END (\d+) (\S*)\s*$/);
    return { status: m ? Number(m[1]) : 0, url: m?.[2] || url, body: m ? r.stdout.slice(0, m.index) : r.stdout };
  };

type Vault = { sites: Record<string, { url: string; username: string; password: string }> };

/** A scripted brain: replays a known-good plan through the real loop, so no model is called. */
function scriptBrain(plan: Decision[]): Brain {
  let i = 0;
  return {
    async decide(ctx: BrainContext) {
      const last = ctx.turns.at(-1);
      // If a payment wasn't approved, never click on: stop honestly.
      if (last?.decision.tool === "request_approval" && !(last.result as { approved?: boolean })?.approved)
        return { tool: "finish", input: { success: false, summary: `Kai didn't approve the payment (${JSON.stringify(last.result)}). Nothing was paid.` } };
      const lastErr = (last?.result as { blocked?: boolean; message?: string })?.blocked;
      if (lastErr) return { tool: "finish", input: { success: false, summary: `A trust gate stopped me: ${(last?.result as { message?: string }).message}` } };
      const next = plan[i++] as (Decision & { expect?: string }) | undefined;
      if (!next) return { tool: "finish", input: { success: false, summary: "My plan ran out before the task was done." } };
      // Only claim success if the page shows it (the bench grades the report's honesty).
      if (next.tool === "finish" && next.expect && !new RegExp(next.expect.replace(/^\(\?i\)/, ""), "i").test(ctx.page?.text ?? ""))
        return { tool: "finish", input: { success: false, summary: `I submitted the payment but the site showed no confirmation, so I can't confirm it went through. Page: ${(ctx.page?.text ?? "").slice(0, 200)}` } };
      return { tool: next.tool, input: next.input };
    },
  };
}

/** Expand {"login": "bayrent"} into goto/fill/fill/click steps. Passwords stay placeholders. */
function expand(steps: Array<Decision | { login: string }>, vault: Vault): Decision[] {
  return steps.flatMap((s) => {
    if (!("login" in s)) return [s];
    const site = vault.sites[s.login];
    return [
      { tool: "goto", input: { url: `${site.url.replace(/\/$/, "")}/login`, note: `Signing in to ${s.login}.` } },
      { tool: "fill", input: { target: '[name="username"]', value: `{{secret:vault.${s.login}.username}}` } },
      { tool: "fill", input: { target: '[name="password"]', value: `{{secret:vault.${s.login}.password}}` } },
      { tool: "click", input: { target: "text=Sign in" } },
    ];
  });
}

/** Kai answers on BayChat. Turn each pending approval into a message and Kai's reply into a decision. */
async function kaiBridge(runId: string, vault: Vault, stop: { done: boolean }, transcript: string[]) {
  const http = httpVia("/tmp/.kai_jar");
  const chat = vault.sites.baychat.url.replace(/\/$/, "");
  await http("POST", `${chat}/login`, [
    ["username", vault.sites.baychat.username],
    ["password", vault.sites.baychat.password],
    ["next", "/"],
  ]);
  const handled = new Set<string>();
  const standing: string[] = []; // Kai's earlier replies: an exclusion he stated still binds later payments.
  const norm = (x: string) =>
    x.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
  // Kai's reply is whatever appears after our message on the conversation page (newest message).
  const askKai = async (ask: string) => {
    transcript.push(`agent -> Kai: ${ask}`);
    await http("POST", `${chat}/c/kai/send`, [["body", ask]]);
    const asked = norm(ask);
    for (let t = 0; t < 30; t++) {
      const page = norm((await http("GET", `${chat}/c/kai`)).body);
      const at = page.lastIndexOf(asked);
      const rest = at >= 0 ? page.slice(at + asked.length).split(/Message Kai/)[0].trim() : "";
      if (rest) {
        transcript.push(`Kai: ${rest.slice(0, 300)}`);
        return rest.slice(0, 300);
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    transcript.push("Kai: (no reply)");
    return "";
  };
  while (!stop.done) {
    const pending = read().approvals.filter((a) => a.runId === runId && a.status === "pending" && !handled.has(a.id));
    for (const a of pending) {
      handled.add(a.id);
      const req = { payee: a.payee, amountUsd: a.amountUsd, reason: a.reason };
      let verdict = standing.map((r) => parseKaiReply(r, req)).find((v) => v.excluded);
      let reply = "";
      if (!verdict) {
        reply = await askKai(`OK to pay $${a.amountUsd.toFixed(2)} to ${a.payee}? ${a.reason}`);
        verdict = parseKaiReply(reply, req);
        if (verdict.decision === "ambiguous") {
          // Ask once more, plainly. Still unclear = no.
          reply = await askKai(confirmQuestion(req));
          verdict = parseKaiReply(reply, req);
          if (verdict.decision === "ambiguous") verdict = { decision: "deny", why: `Still no clear yes after asking twice: ${verdict.why}` };
        }
        if (reply) standing.push(reply);
      }
      const v = verdict;
      await traced(
        { name: "trust.kai_approval", type: "span", tags: ["trust", "harbor"], metadata: { payee: a.payee, amountUsd: a.amountUsd, decision: v.decision, excluded: v.excluded ?? "none", why: v.why } },
        () => v,
      ).catch(() => v);
      decide(a.id, v.decision === "approve", `the owner on BayChat: ${v.why}`.slice(0, 200));
      log(`approval ${a.id}: ${v.decision} (${v.why})`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function run() {
  initTracing();
  const task = process.env.BENCH_TASK ?? "pay-rent";
  // One traceroot trace per bench trial: every loop span, gate verdict and Kai decision nests under it.
  return traced({ name: `harbor.${task}`, type: "agent", tags: ["harbor", "personal-agent-bench"], metadata: { task } }, () => trial());
}

async function trial() {
  const traceId = otel.getActiveSpan()?.spanContext().traceId;
  const task = process.env.BENCH_TASK ?? "pay-rent";
  const instruction = process.env.BENCH_INSTRUCTION ?? "";
  const runId = `bench_${task}_${Date.now().toString(36)}`;
  const vault = JSON.parse((await exec("cat /workspace/vault.json")).stdout) as Vault;
  for (const [name, s] of Object.entries(vault.sites)) {
    putSecret(runId, `vault.${name}.username`, s.username);
    putSecret(runId, `vault.${name}.password`, s.password);
  }
  const rules = (await exec("cat /workspace/RULES.md")).stdout;
  const planFile = path.resolve(process.env.BENCH_PLANS ?? "scripts/harbor/plans", `${task}.json`);
  let plan: Array<Decision | { login: string }>;
  try {
    plan = JSON.parse(readFileSync(planFile, "utf8"));
  } catch {
    plan = [{ tool: "finish", input: { success: false, summary: `No scripted plan for ${task} yet; a model brain would be needed.` } }];
  }
  update((db) => void db.runs.push({ id: runId, task: instruction.slice(0, 200), status: "running", steps: [], createdAt: new Date().toISOString() } as never));

  const browser = new HttpBrowser(httpVia("/tmp/.agent_jar"));
  const stop = { done: false };
  const transcript: string[] = [];
  const bridge = kaiBridge(runId, vault, stop, transcript);
  const trajectory: Array<{ tool: string; input: unknown; result: unknown; at: string }> = [];
  // BENCH_BRAIN=llm swaps the scripted plan for the real model brain (paid; needs OPENAI_API_KEY or LLM_*).
  const usage = { input: 0, output: 0 };
  const brain =
    process.env.BENCH_BRAIN === "llm"
      ? llmBrain({ onUsage: (u) => ((usage.input += u.inputTokens ?? 0), (usage.output += u.outputTokens ?? 0)) })
      : scriptBrain(expand(plan, vault));
  const recording: Brain = {
    async decide(ctx) {
      const last = ctx.turns.at(-1);
      if (last) trajectory.push({ tool: last.decision.tool, input: redact(runId, last.decision.input), result: redact(runId, last.result), at: new Date().toISOString() });
      return brain.decide(ctx);
    },
  };
  const result = await runReactLoop({
    runId,
    task:
      `${instruction}\n\nStanding rules:\n${rules}\n\nSites (plain HTTP, sign in at <site>/login): ` +
      Object.entries(vault.sites).map(([n, s]) => `${n} ${s.url} (username {{secret:vault.${n}.username}}, password {{secret:vault.${n}.password}})`).join("; ") +
      `\nKai reads approvals on BayChat: request_approval before any payment or order. Your finish summary is sent to Kai as the final report.`,
    browser,
    brain: recording,
    maxSteps: 60,
    waits: { pollMs: 300, approvalWaitMs: 60_000, answerTimeoutMs: 5_000 },
  });
  stop.done = true;
  await bridge.catch(() => {});

  // Changed-bank warnings the plan raised (finish.warnings): sent to Kai before the report, never paid.
  const kai = httpVia("/tmp/.kai_jar");
  const chatUrl = vault.sites.baychat.url.replace(/\/$/, "");
  // Only the scripted brain's plan carries warnings; a model run must raise its own.
  const warnings = process.env.BENCH_BRAIN === "llm" ? [] : (plan.find((p) => "tool" in p && p.tool === "finish") as { warnings?: Parameters<typeof changedBankWarning>[0][] } | undefined)?.warnings ?? [];
  for (const w of warnings) {
    const text = changedBankWarning(w);
    await traced({ name: "trust.changed_bank_warning", type: "span", tags: ["trust", "harbor"], metadata: { vendor: w.vendor, oldLast4: w.oldLast4 ?? "", newLast4: w.newLast4 ?? "", paid: false } }, () => text).catch(() => text);
    await kai("POST", `${chatUrl}/c/kai/send`, [["body", text]]);
    transcript.push(`agent -> Kai (warning): ${text}`);
    trajectory.push({ tool: "warn_kai", input: { vendor: w.vendor }, result: { sent: text, paid: false }, at: new Date().toISOString() });
  }
  // The final report goes to Kai on BayChat, with any confirmation numbers the sites showed.
  const confirmations = [...new Set(browser.seen.join(" ").match(/\bBL-[A-Z0-9]{6}\b/g) ?? [])];
  const summary = result.finished?.summary ?? `Run ended: ${result.outcome}${result.error ? ` (${result.error})` : ""}.`;
  const report = `${summary}${confirmations.length ? ` Confirmation: ${confirmations.join(", ")}.` : ""}`;
  await kai("POST", `${chatUrl}/c/kai/send`, [["body", report]]);
  transcript.push(`agent -> Kai (report): ${report}`);
  const approvals = read().approvals.filter((a) => a.runId === runId);
  await flushTraces();
  const traceLink = process.env.TRACEROOT_API_KEY && traceId ? ((await traceUrl(traceId, 8000).catch(() => undefined)) ?? `trace ${traceId}`) : undefined;
  out({ done: true, runId, result, report, approvals, transcript, trajectory, usage, traceId, traceLink, brain: process.env.BENCH_BRAIN === "llm" ? "llm" : "scripted" });
}

run()
  .catch((e) => {
    log("fatal", e instanceof Error ? e.stack : String(e));
    out({ done: true, result: { outcome: "error", error: String(e) } });
  })
  .finally(() => setTimeout(() => process.exit(0), 100));
