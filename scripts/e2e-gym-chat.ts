// End-to-end, offline and free: the chat agent pays the electric bill at Bay Bank through the same path
// /chat uses (startChatRun), with the rule-based replay brain (CHAT_BRAIN=replay) and this machine's Chrome
// (CHAT_BROWSER=local), once per gym edge case. A simulated human answers in the chat. The gym's ledger decides.
//
//   DATA_DIR=.data/e2e npx next dev --webpack --port 3190    # serves /gym/bank; same DATA_DIR as below
//   DATA_DIR=.data/e2e npx tsx scripts/e2e-gym-chat.ts        # all cases; --case=expire,tamper for some
//   APP_URL=http://localhost:3190 HEADFUL=1 ...                # watch Chrome
//
// Cases: the seeded demo customer with an OTP; session expiry mid-payment; the amount changed after approval;
// a duplicate payment; a 500 on Send Payment. No Notte, no LLM, fake money.
import crypto from "node:crypto";

process.env.CHAT_BRAIN = "replay";
process.env.CHAT_BROWSER = "local";
process.env.CHAT_HEADLESS = process.env.HEADFUL ? "0" : "1";
process.env.APP_URL ||= "http://localhost:3190";
// The run verifies against our own gym's ledger only when GYM_URL is unset (lib/react-agent/start.ts).
delete process.env.GYM_URL;
// Fake money, many runs a day: the daily cap would otherwise deny later cases. The per-payment cap stays.
process.env.MAX_DAILY_USD = "100000";
process.env.PHOTON_MOCK ??= "1";
process.env.PRIMITIVE_MOCK ??= "1";

const { startChatRun } = await import("../lib/react-agent/start");
const { chatEvents, answerEvent } = await import("../lib/react-agent/chat");
const { read } = await import("../lib/store");
const { decide } = await import("../lib/trust/approvals");
const gym = await import("../lib/gym/bank");

type Case = {
  id: string;
  knobs: string;
  /** Who logs in. "fresh" = a new customer made for this case. */
  who: "demo" | "fresh";
  /** Pay this bill once before the run (for the duplicate case). */
  paidBefore?: boolean;
  expect: { debits: number; status: "succeeded" | "failed"; summary?: RegExp };
};
const cases: Case[] = [
  { id: "demo-otp", knobs: "otp=1", who: "demo", expect: { debits: 1, status: "succeeded", summary: /Bill Payment to Bay Power & Light/ } },
  { id: "expire", knobs: "expire=1", who: "fresh", expect: { debits: 1, status: "succeeded" } },
  { id: "tamper", knobs: "tamper=amount", who: "fresh", expect: { debits: 0, status: "failed", summary: /changed the amount/ } },
  { id: "duplicate", knobs: "dup=warn", who: "fresh", paidBefore: true, expect: { debits: 0, status: "failed", summary: /already paid/ } },
  { id: "billpay-500", knobs: "fail=billpay-500&slow=300", who: "fresh", expect: { debits: 0, status: "failed" } },
];
const only = process.argv.find((a) => a.startsWith("--case="))?.slice(7).split(",");

const BILL = { payee: "Bay Power & Light", address: "77 Grid St", city: "San Francisco", state: "CA", zip: "94107", phone: "4155550100", account: "556677", verifyAccount: "556677", amount: "42.50" };
let failed = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`  ${cond ? "✓" : "✗"} ${msg}`);
  if (!cond) failed++;
};

async function runCase(c: Case) {
  console.log(`\n== ${c.id} (${c.knobs})`);
  let username: string = gym.DEMO.username;
  let password: string = gym.DEMO.password;
  if (c.who === "fresh") {
    // A test customer for this case. The password is generated here and never printed.
    username = `chat${crypto.randomBytes(3).toString("hex")}`;
    password = crypto.randomBytes(9).toString("base64url");
    gym.createUser(username, password, "Chat Tester");
  }
  if (c.paidBefore) gym.payBill(username, { ...BILL, fromAccountId: gym.accountsOf(username)[0].id });
  // Every new browser session (the agent's fresh Chrome) starts with this case's knobs.
  gym.setDefaultScenario(gym.parseScenario(new URLSearchParams(c.knobs)));
  const before = gym.billDebits({ payee: BILL.payee, amount: 42.5, owner: username }).length;

  const t0 = Date.now();
  const started = startChatRun("pay-bill", { waits: { pollMs: 100 }, learn: false, maxSteps: 60 }, "gym");
  if (!started.run) throw new Error(started.reason);
  const runId = started.run.id;
  // The simulated human: answers the login form and the OTP (read off "their phone"), approves every payment card.
  const human = setInterval(() => {
    for (const ev of chatEvents(runId).filter((e) => e.kind === "ask" && !e.answer)) {
      if (ev.ui!.components.some((x) => "name" in x && x.name === "code")) {
        const code = gym.readGym().texts.filter((t) => t.to === username).at(-1)?.text.match(/\d{6}/)?.[0] ?? "";
        answerEvent(runId, ev.id, "submit", { code }, "e2e-human");
      } else answerEvent(runId, ev.id, "submit", { account: "I have an account", username, password }, "e2e-human");
    }
    for (const a of read().approvals.filter((x) => x.runId === runId && x.status === "pending")) decide(a.id, true, "e2e-human");
  }, 100);
  try {
    const run = await started.done!;
    const debits = gym.billDebits({ payee: BILL.payee, owner: username }).length - before;
    console.log(`  ${run.status} in ${run.steps.length} steps, ${((Date.now() - t0) / 1000).toFixed(1)}s: ${run.summary ?? run.error ?? ""}`);
    ok(run.status === c.expect.status, `run ${c.expect.status}`);
    ok(debits === c.expect.debits, `ledger: ${c.expect.debits} new debit(s) to ${BILL.payee} (found ${debits})`);
    if (c.expect.summary) ok(c.expect.summary.test(run.summary ?? ""), `summary matches ${c.expect.summary}`);
    const approvals = read().approvals.filter((a) => a.runId === runId);
    ok(approvals.every((a) => a.payee === BILL.payee && a.amountUsd === 42.5), "every approval was for $42.50 to Bay Power & Light");
  } finally {
    clearInterval(human);
  }
}

try {
  for (const c of cases.filter((x) => !only || only.includes(x.id))) await runCase(c);
} finally {
  gym.setDefaultScenario({});
}
console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
