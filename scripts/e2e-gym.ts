// End-to-end, offline: the ReAct chat agent pays the $42.50 bill at Bay Bank (our gym) in local Chrome,
// through a human check, a log in, an OTP and an approval, with a simulated human answering in the chat.
//
//   npx next dev --webpack --port 3190            # serves /gym/bank
//   npx tsx scripts/e2e-gym.ts                     # scripted model: free, deterministic
//   npx tsx scripts/e2e-gym.ts --llm               # the real model (paid LLM calls; one run is ~20-30 calls)
//   GYM_URL=http://localhost:3190 HEADFUL=1 ...     # watch Chrome
//
// Passes only if the gym's ledger shows exactly one matching debit and no password or code was stored.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { LocalBrowser } from "../lib/react-agent/local-browser";
import { runReactLoop, type Brain, type BrainContext, type Decision } from "../lib/react-agent/loop";
import { chatTask } from "../lib/react-agent/tasks";
import { chatEvents, answerEvent, registerRun, unregisterRun } from "../lib/react-agent/chat";
import { clearSecrets } from "../lib/react-agent/secrets";
import { createUser, readGym, billDebits } from "../lib/gym/bank";
import { read, update, id, now } from "../lib/store";
import { decide } from "../lib/trust/approvals";
import { config } from "../lib/config";

const base = (process.env.GYM_URL || "http://localhost:3190").replace(/\/$/, "");
process.env.GYM_URL = base;
const useLlm = process.argv.includes("--llm");
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "✓" : "✗"} ${msg}`);
  if (!cond) process.exitCode = 1;
};

// A test customer for this run. The password is generated here and never printed.
const username = `e2e${crypto.randomBytes(3).toString("hex")}`;
const password = crypto.randomBytes(9).toString("base64url");
createUser(username, password, "Demo Tester");

const B = `${base}/gym/bank`;
const fill = (target: string, value: string): Decision => ({ tool: "fill", input: { target, value } });
const lastResult = (c: BrainContext) => c.turns.at(-1)?.result as { values?: Record<string, string> };
const askResult = (c: BrainContext, i: number) => (c.turns.filter((t) => t.decision.tool === "ask_user")[i]?.result as { values: Record<string, string> }).values;

/** What a good model does on this page, step by step. */
const script: Array<Decision | ((c: BrainContext) => Decision)> = [
  { tool: "ask_user", input: { title: "Log in to Bay Bank", reason: "You're logged out. The password goes straight into the bank's page.", note: "I need your Bay Bank login.",
      fields: [{ name: "account", label: "Account", kind: "choice", options: ["I have an account", "Register a new demo account"] }, { name: "username", label: "Username", kind: "text" }, { name: "password", label: "Password", kind: "secret" }] } },
  (c) => fill("#username", lastResult(c).values!.username),
  (c) => fill("#password", askResult(c, 0).password),
  { tool: "click", input: { target: 'input[value="Log In"]', note: "Logging in." } },
  { tool: "ask_user", input: { title: "Verification code", reason: "Bay Bank texted a code to your phone.", fields: [{ name: "code", label: "Verification code", kind: "otp" }] } },
  (c) => fill("#otp", lastResult(c).values!.code),
  { tool: "click", input: { target: 'input[value="Verify"]' } },
  { tool: "save_login", input: {} },
  { tool: "goto", input: { url: `${B}/billpay`, note: "Opening Bill Pay." } },
  fill('input[name="payee.name"]', "Bay Power & Light"),
  fill('input[name="payee.address.street"]', "77 Grid St"),
  fill('input[name="payee.address.city"]', "San Francisco"),
  fill('input[name="payee.address.state"]', "CA"),
  fill('input[name="payee.address.zipCode"]', "94107"),
  fill('input[name="payee.phoneNumber"]', "4155550100"),
  fill('input[name="payee.accountNumber"]', "556677"),
  fill('input[name="verifyAccount"]', "556677"),
  fill('input[name="amount"]', "42.50"),
  { tool: "request_approval", input: { action: "bill payment", payee: "Bay Power & Light", amountUsd: 42.5, reason: "December electricity bill", note: "Asking you before I pay." } },
  { tool: "click", input: { target: 'input[value="Send Payment"]' } },
  { tool: "observe", input: {} },
  (c) => ({ tool: "finish", input: { success: /Bill Payment Complete/.test(c.page?.text ?? ""), summary: (c.page?.text ?? "").split("\n").find((l) => /Bill Payment to/.test(l)) ?? "no receipt" } }),
];
function scripted(): Brain {
  let i = 0;
  return { decide: async (ctx) => { const s = script[i++]; if (!s) throw new Error("script ended"); return typeof s === "function" ? s(ctx) : s; } };
}

async function main() {
  const browser = await LocalBrowser.launch({ headless: !process.env.HEADFUL });
  const runId = id("run");
  const startedAt = now();
  update((db) => void db.runs.push({ id: runId, userId: "me", kind: "chat", choreId: "pay-electric-bill", status: "running", steps: [], startedAt }));
  const signal = registerRun(runId);
  const task = chatTask("pay-bill", "gym");

  // The simulated human: solves the human check in the "live view", answers forms, reads the code off their phone, approves.
  const human = setInterval(async () => {
    for (const ev of chatEvents(runId).filter((e) => (e.kind === "ask" || e.kind === "handoff") && !e.answer)) {
      if (ev.kind === "handoff") {
        await browser.page.check('input[name="human"]').catch(() => {});
        await browser.page.click('input[value="Continue"]').catch(() => {});
        answerEvent(runId, ev.id, "done", {}, "e2e-human");
      } else if (ev.ui!.components.some((c) => "name" in c && c.name === "code")) {
        const text = readGym().texts.filter((t) => t.to === username).at(-1)?.text ?? "";
        answerEvent(runId, ev.id, "submit", { code: text.match(/\d{6}/)?.[0] ?? "" }, "e2e-human");
      } else answerEvent(runId, ev.id, "submit", { account: "I have an account", username, password }, "e2e-human");
    }
    for (const a of read().approvals.filter((x) => x.runId === runId && x.status === "pending")) decide(a.id, true, "e2e-human");
  }, 100);

  let brain: Brain = scripted();
  if (useLlm) brain = (await import("../lib/react-agent/brain")).llmBrain();
  const t0 = Date.now();
  try {
    await browser.goto(`${B}/billpay?otp=1&check=1&fail=&drop=`);
    const result = await runReactLoop({ runId, task: task.task, browser, brain, signal, allowedHosts: task.allowedHosts, blockedUrls: task.blockedUrls, waits: { pollMs: 100 }, maxSteps: 45 });
    console.log(`outcome: ${result.outcome} in ${result.steps} steps, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    if (result.finished) console.log(`summary: ${result.finished.summary}`);
    ok(result.outcome === "finished" && result.finished?.success, "agent finished and says paid");
    const debits = billDebits({ payee: "Bay Power & Light", amount: 42.5, owner: username });
    ok(debits.length === 1, `ledger: exactly one $42.50 debit to Bay Power & Light (found ${debits.length}${debits[0] ? `, ${debits[0].id}` : ""})`);
    const events = chatEvents(runId);
    ok(events.some((e) => e.kind === "handoff"), "human check was handed to the human");
    ok(events.some((e) => e.kind === "approval"), "payment approval was asked in the chat");
    const db = fs.readFileSync(path.resolve(config.dataDir, "db.json"), "utf8");
    const code = readGym().texts.filter((t) => t.to === username).at(-1)?.text.match(/\d{6}/)?.[0];
    ok(!db.includes(password) && (!code || !db.includes(code)), "no password or code in db.json");
    update((db) => Object.assign(db.runs.find((r) => r.id === runId)!, { status: result.finished?.success ? "succeeded" : "failed", summary: result.finished?.summary, endedAt: now() }));
  } finally {
    clearInterval(human);
    clearSecrets(runId);
    unregisterRun(runId);
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
