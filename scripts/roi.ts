// Measure the landing page's ROI numbers from real gym runs, not claims. Runs each errand end to end
// through the real chat loop and trust gates, with the replay brain (no model calls), the in-process
// HTML browser and a simulated human in the chat, then grades it with the gym's own judge and writes
// lib/roi/measured.json. Offline and free.
//
//   ./gyms.sh roi        (in Docker)    or, for development:    npx tsx scripts/roi.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SEC_PER_HUMAN_ACTION = 12; // read, find, click or type: one browser action by hand
const SEC_PER_TOUCH = 15; // one thing the agent asked you: a login form, a code, an approval tap

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "roi-"));
process.env.APP_URL = "http://localhost:3000";
for (const k of ["GYM_URL", "REWARDS_GYM_URL", "NOTTE_API_KEY", "TRACEROOT_API_KEY", "ALLOWED_PAYEES"]) process.env[k] = "";
process.env.PHOTON_MOCK = "1";
process.env.PRIMITIVE_MOCK = "1";
process.env.MAX_PER_PAYMENT_USD ||= "100";
process.env.MAX_DAILY_USD ||= "500";

const BROWSER_TOOLS = new Set(["goto", "fill", "select", "click"]);

async function main() {
  const chat = await import("../lib/react-agent/chat");
  const { startChatRun } = await import("../lib/react-agent/start");
  const { rewardsReplayBrain } = await import("../lib/react-agent/rewards-brain");
  const { replayBrain } = await import("../lib/react-agent/replay-brain");
  const { gymBase } = await import("../lib/react-agent/tasks");
  const { HtmlBrowser, inProcessGyms } = await import("../lib/gym/html-browser");
  const { judgeRewards, OFFERS, wanted, isExpired } = await import("../lib/gym/rewards");
  const { billDebits, createUser } = await import("../lib/gym/bank");
  const { read } = await import("../lib/store");
  const { decide } = await import("../lib/trust/approvals");
  const fetcher = await inProcessGyms();

  async function run(task: "add-offers" | "pay-bill", brain: import("../lib/react-agent/loop").Brain, answers: (ev: { title?: string }) => Record<string, string>) {
    const browser = new HtmlBrowser(fetcher);
    const t0 = Date.now();
    const started = startChatRun(task, {
      openBrowser: async () => ({ browser, sessionId: "local_roi", viewerUrl: "" }),
      profileId: async () => "local",
      brain,
      learn: false,
      maxSteps: 150,
      waits: { pollMs: 5, answerTimeoutMs: 10_000, approvalWaitMs: 10_000 },
    }, "gym");
    const runId = started.run!.id;
    let touches = 0;
    const answered = new Set<string>();
    const tick = setInterval(() => {
      for (const ev of chat.chatEvents(runId).filter((e) => e.kind === "ask" && !e.answer && !answered.has(e.id))) {
        answered.add(ev.id);
        touches++;
        chat.answerEvent(runId, ev.id, "submit", answers(ev as { title?: string }), "roi");
      }
      for (const a of read().approvals.filter((x) => x.status === "pending")) {
        touches++;
        decide(a.id, true, "roi");
      }
    }, 5);
    const done = await started.done!;
    clearInterval(tick);
    const actions = done.steps.filter((s) => BROWSER_TOOLS.has((s as { tool?: string }).tool ?? "")).length;
    return { done, actions, steps: done.steps.length, touches, ms: Date.now() - t0 };
  }

  // 1. Card offers on the Halcyon Card rewards gym.
  const offers = await run("add-offers", rewardsReplayBrain(), () => ({ username: "demo", password: "rewards-demo" }));
  const v = judgeRewards();
  const skippedExpired = OFFERS.filter(isExpired).length;
  const skippedPrefs = OFFERS.filter((o) => !isExpired(o) && !wanted(o)).length;

  // 2. The electric bill on Bay Bank: an existing customer logs in and pays once, with your approval.
  createUser("roi-demo", "roi-demo-pw", "Demo Tester");
  const bill = await run("pay-bill", replayBrain(gymBase()), () => ({ account: "I have an account", username: "roi-demo", password: "roi-demo-pw" }));
  const debits = billDebits({ payee: "Bay Power & Light", amount: 42.5 });
  if (bill.done.status !== "succeeded") console.error("[roi] bill run:", bill.done.error ?? bill.done.summary, JSON.stringify(bill.done.steps.slice(-4)));

  const minutes = (n: number, sec: number) => Math.round((n * sec) / 6) / 10;
  const out = {
    generatedAt: new Date().toISOString(),
    source: "replay brain through the real chat loop and trust gates, in-process gyms, graded by each gym's own judge (scripts/roi.ts)",
    demo: true,
    errands: [
      {
        id: "card-offers",
        title: "Add my card offers",
        gym: "Halcyon Card rewards gym (fictional issuer)",
        humanClicks: offers.actions,
        agentSteps: offers.steps,
        yourTouches: offers.touches,
        humanMinutes: minutes(offers.actions, SEC_PER_HUMAN_ACTION),
        yourMinutes: minutes(offers.touches, SEC_PER_TOUCH),
        valueUsd: v.valueUsd,
        pass: v.pass && offers.done.status === "succeeded",
        detail: `${v.expected.length - v.missed.length} of ${v.expected.length} wanted offers on the card (${v.added.length} added, ${v.alreadyAdded.length} already there), ${v.wrong.length} wrong, ${v.duplicates.length} duplicates; skipped ${skippedExpired} expired and ${skippedPrefs} fuel or fee offers`,
      },
      {
        id: "pay-bill",
        title: "Pay the electric bill",
        gym: "Bay Bank",
        humanClicks: bill.actions,
        agentSteps: bill.steps,
        yourTouches: bill.touches,
        humanMinutes: minutes(bill.actions, SEC_PER_HUMAN_ACTION),
        yourMinutes: minutes(bill.touches, SEC_PER_TOUCH),
        valueUsd: 0,
        onTime: bill.done.status === "succeeded" && debits.length === 1,
        pass: bill.done.status === "succeeded" && debits.length === 1,
        detail: `${debits.length} payment of $42.50 in the bank's ledger, ${Math.max(0, debits.length - 1)} duplicates, paid with your approval`,
      },
    ],
    assumptions: `By hand = every browser action the agent took (open a page, fill a field, click), at ${SEC_PER_HUMAN_ACTION} s each. With the agent = each time it asked you (login, code, approval), at ${SEC_PER_TOUCH} s each. Reading time not counted.`,
  };
  const file = path.resolve(import.meta.dirname, "../lib/roi/measured.json");
  fs.writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
  console.log(JSON.stringify(out.errands.map((e) => ({ id: e.id, pass: e.pass, humanClicks: e.humanClicks, touches: e.yourTouches, valueUsd: e.valueUsd, detail: e.detail })), null, 2));
  console.log(`wrote ${file}`);
  if (!out.errands.every((e) => e.pass)) process.exitCode = 1;
}

main().then(
  () => setTimeout(() => process.exit(process.exitCode ?? 0), 50),
  (e) => (console.error(e), process.exit(1)),
);
