// Live check of the chat agent on the real Notte browser and model, the way a user drives it from the web
// chat. A simulated human answers asks and approves payments, only on the test targets below.
//
//   DATA_DIR=.data/live PHOTON_MOCK=1 PRIMITIVE_MOCK=1 GYM_URL=https://<deployed app> npx tsx scripts/live-check.ts cream bill
//
// Targets: "bill" (Bay Bank, the app's own fake bank) must be paid. "cream" (checkout.stripe.dev) can't be:
// since at least Dec 2026 Stripe's checkout script returns before paying when the page is embedded there, with
// no error. A good run on it fills the form, sees Pay do nothing, and says so. Each run costs a Notte session
// and model calls.
import fs from "node:fs";

const CASES = {
  cream: { text: "Buy the cream on checkout.stripe.dev (Stripe test mode), up to $40", hosts: ["checkout.stripe.dev", "stripe"] },
  bill: { text: "Pay my electric bill, up to $50", hosts: ["bay power", "gym/bank"] },
} as const;
type Case = keyof typeof CASES;

/** Bay Bank's demo login (lib/gym/bank.ts DEMO): a fake bank's test account. */
const GYM_LOGIN = { username: "demo", password: "demo1234" };

async function main() {
  const which = (process.argv.slice(2).filter((a): a is Case => a in CASES) as Case[]);
  if (!which.length) throw new Error(`Name a case: ${Object.keys(CASES).join(", ")}`);
  if (!process.env.DATA_DIR) throw new Error("Set DATA_DIR to a scratch copy of the data.");
  const { handleInbound } = await import("../lib/inbound");
  const { read } = await import("../lib/store");
  const { decide } = await import("../lib/trust/approvals");
  const { answerEvent } = await import("../lib/react-agent/chat");

  // Bay Bank is paid from a bank account at the bank: the test Wallet gets one, as a user adds it.
  if (which.includes("bill")) {
    const { addBankAccount } = await import("../lib/wallet");
    const gym = `${(process.env.GYM_URL || process.env.APP_URL || "").replace(/\/$/, "")}/gym/bank`;
    if (!read().wallet.paymentMethods.some((p) => p.kind === "bank_account")) addBankAccount({ label: "Bay Bank checking", site: gym });
  }
  const results: string[] = [];
  for (const c of which) {
    const started = Date.now();
    const r = await handleInbound({ channel: "web", text: CASES[c].text });
    const conv = r.conversationId;
    console.log(`\n=== ${c}: ${r.reply ?? ""}`);
    const handled = new Set<string>();
    let run;
    for (;;) {
      await new Promise((res) => setTimeout(res, 2000));
      const db = read();
      run = db.runs.find((x) => x.conversationId === conv);
      if (!run) {
        if (Date.now() - started > 60_000) break;
        continue;
      }
      // Approvals: only for this run, on a test target, within the case's limit.
      for (const a of db.approvals.filter((x) => x.runId === run!.id && x.status === "pending" && !handled.has(x.id))) {
        handled.add(a.id);
        const ok = a.amountUsd <= 50;
        console.log(`  approval: $${a.amountUsd} to ${a.payee} -> ${ok ? "approve" : "deny"}`);
        decide(a.id, ok, "live-check");
      }
      // Asks: a login gets Bay Bank's demo account; a stuck question ends the check as a failure.
      for (const ev of db.chat.filter((x) => x.runId === run!.id && (x.kind === "ask" || x.kind === "handoff") && !x.answer && !handled.has(x.id))) {
        handled.add(ev.id);
        const title = ev.ui?.title ?? ev.text;
        if (/stuck/i.test(title)) {
          console.log(`  STUCK: ${ev.text} ${JSON.stringify(ev.ui?.components?.find((x) => x.id === "reason") ?? "")}`);
          answerEvent(run.id, ev.id, "cancel", {}, "live-check");
          continue;
        }
        const values: Record<string, string> = {};
        const inputs = (ev.ui?.components ?? []).filter((x) => x.component === "TextField" || x.component === "ChoicePicker") as unknown as Array<{ name: string; label?: string; options?: string[] }>;
        for (const f of inputs) {
          const k = `${f.name} ${f.label ?? ""}`.toLowerCase();
          if (/user|login/.test(k)) values[f.name] = GYM_LOGIN.username;
          else if (/pass/.test(k)) values[f.name] = GYM_LOGIN.password;
          else if (f.options?.length) values[f.name] = f.options.find((o) => /have an account|yes|continue/i.test(o)) ?? f.options[0];
          else values[f.name] = "";
        }
        console.log(`  ask: ${title} -> ${Object.keys(values).join(", ") || "done"}`);
        answerEvent(run.id, ev.id, ev.kind === "handoff" ? "done" : "submit", values, "live-check");
      }
      if (run.endedAt || ["succeeded", "failed"].includes(run.status)) break;
      if (Date.now() - started > 14 * 60_000) break;
    }
    const secs = Math.round((Date.now() - started) / 1000);
    const line = run
      ? `${c}: ${run.status} in ${secs}s, ${run.steps?.length ?? 0} steps. ${run.error ?? ""} ${run.summary ?? ""}`.trim()
      : `${c}: no run started (${secs}s)`;
    console.log(`  -> ${line}`);
    if (run) {
      for (const s of run.steps ?? []) {
        const { note: _n, ...inp } = (s.input ?? {}) as Record<string, unknown>;
        const out = s.tool === "observe" ? { url: (s.output as { url?: string })?.url } : s.output;
        console.log(`     ${s.at.slice(11, 19)} ${s.tool} ${JSON.stringify(inp).slice(0, 100)} -> ${JSON.stringify(out).slice(0, 160)}`);
      }
    }
    results.push(line);
  }
  console.log(`\n=== RESULTS\n${results.join("\n")}`);
  fs.appendFileSync(`${process.env.DATA_DIR}/live-check.log`, `${new Date().toISOString()}\n${results.join("\n")}\n\n`);
  process.exit(0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
