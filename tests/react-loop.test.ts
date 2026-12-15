// The ReAct chat agent, offline: a fake ParaBank, a scripted "model", and a simulated human in the chat.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeParaBank } from "./fixtures/fake-parabank";
import type { Brain, BrainContext, Decision } from "@/lib/react-agent/loop";

let dir: string;
beforeEach(() => {
  vi.resetModules();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "hb-react-"));
  process.env.DATA_DIR = dir;
  process.env.MAX_PER_PAYMENT_USD = "50";
  process.env.MAX_DAILY_USD = "200";
  process.env.ALLOWED_PAYEES = "";
  process.env.PHOTON_MOCK = "1";
  process.env.PRIMITIVE_MOCK = "1";
  process.env.TRACEROOT_API_KEY = "";
  process.env.NOTTE_API_KEY = "";
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const load = async () => ({
  ...(await import("@/lib/react-agent/loop")),
  ...(await import("@/lib/react-agent/chat")),
  ...(await import("@/lib/react-agent/start")),
  ...(await import("@/lib/react-agent/handle")),
  ...(await import("@/lib/react-agent/secrets")),
  ...(await import("@/lib/store")),
  ...(await import("@/lib/trust/approvals")),
});

type Step = Decision | ((ctx: BrainContext) => Decision);
/** A "model" that plays back a script and remembers everything it was shown. */
function scripted(steps: Step[]) {
  const seen: BrainContext[] = [];
  let i = 0;
  return {
    seen,
    calls: () => i,
    brain: {
      async decide(ctx: BrainContext): Promise<Decision> {
        seen.push(JSON.parse(JSON.stringify(ctx)));
        const s = steps[i++];
        if (!s) return { tool: "finish", input: { success: false, summary: "script ended" } };
        return typeof s === "function" ? s(ctx) : s;
      },
    },
  };
}
const last = (ctx: BrainContext) => ctx.turns.at(-1)?.result as Record<string, any>;
const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
};
const fast = { pollMs: 10, answerTimeoutMs: 5000, approvalWaitMs: 5000, commitSettleMs: 0, verifyRetryMs: 0 };

const PASSWORD = "Sup3r-Secret-pw!";
const login: Step[] = [
  {
    tool: "ask_user",
    input: {
      title: "Log in to ParaBank",
      reason: "You're logged out. Your password goes straight into the bank's page.",
      fields: [
        { name: "username", label: "Username", kind: "text" },
        { name: "password", label: "Password", kind: "secret" },
      ],
      note: "I need your ParaBank login.",
    },
  },
  (ctx) => ({ tool: "fill", input: { target: 'input[name="username"]', value: last(ctx).values.username } }),
  (ctx) => ({ tool: "fill", input: { target: 'input[name="password"]', value: ctx.turns.at(-2)!.result && (ctx.turns.at(-2)!.result as any).values.password } }),
  { tool: "click", input: { target: 'input[value="Log In"]' } },
  { tool: "save_login", input: {} },
];
const fillBill = (amount = "42.50"): Step[] => [
  { tool: "goto", input: { url: "https://parabank.parasoft.com/parabank/billpay.htm" } },
  { tool: "fill", input: { target: 'input[name="payee.name"]', value: "Bay Power & Light" } },
  { tool: "fill", input: { target: 'input[name="payee.accountNumber"]', value: "556677" } },
  { tool: "fill", input: { target: 'input[name="verifyAccount"]', value: "556677" } },
  { tool: "fill", input: { target: 'input[name="amount"]', value: amount } },
];
const approve42 = { tool: "request_approval", input: { action: "bill payment", payee: "Bay Power & Light", amountUsd: 42.5, reason: "Electric bill" } };
const send = { tool: "click", input: { target: 'input[value="Send Payment"]' } };

/** The human in the chat: answers asks and handoffs as they appear. */
function human(m: Awaited<ReturnType<typeof load>>, runId: string, answer: (ev: any) => { action: "submit" | "done" | "cancel"; values?: Record<string, string | undefined> } | undefined) {
  const t = setInterval(() => {
    for (const ev of m.chatEvents(runId).filter((e) => (e.kind === "ask" || e.kind === "handoff") && !e.answer)) {
      const a = answer(ev);
      if (a) m.answerEvent(runId, ev.id, a.action, a.values ?? {}, "test");
    }
  }, 10);
  return () => clearInterval(t);
}
const approveWhenAsked = (m: Awaited<ReturnType<typeof load>>, approve = true) => {
  const t = setInterval(() => {
    for (const a of m.read().approvals.filter((x) => x.status === "pending")) m.decide(a.id, approve, "test");
  }, 10);
  return () => clearInterval(t);
};

async function startRun(m: Awaited<ReturnType<typeof load>>, bank: FakeParaBank, steps: Step[], task: "pay-bill" | "connect" = "pay-bill", extra: Pick<Brain, "reflect"> = {}) {
  const s = scripted(steps);
  const started = m.startChatRun(task, {
    openBrowser: async () => ({ browser: bank, sessionId: "sess_fake", viewerUrl: "https://viewer.example/embed" }),
    profileId: async () => "profile_fake",
    brain: { ...s.brain, ...extra },
    verify: async () => bank.page === "done",
    learn: false,
    waits: fast,
  }, "parabank");
  expect(started.run).toBeDefined();
  return { ...s, runId: started.run!.id, done: started.done! };
}

describe("ReAct chat agent: full pay-bill flow", () => {
  it("logs in through a chat form, asks for approval, pays once, and never stores the password", async () => {
    const m = await load();
    const bank = new FakeParaBank();
    bank.users.set("demo-user", PASSWORD);
    const r = await startRun(m, bank, [...login, ...fillBill(), send, approve42, send, send, { tool: "finish", input: { success: true, summary: "Paid $42.50 to Bay Power & Light." } }]);
    const stopHuman = human(m, r.runId, (ev) => (ev.kind === "ask" ? { action: "submit", values: { username: "demo-user", password: PASSWORD } } : undefined));
    const stopApprover = approveWhenAsked(m);
    const run = await r.done;
    stopHuman();
    stopApprover();

    expect(run.status).toBe("succeeded");
    expect(bank.payments).toEqual([{ payee: "Bay Power & Light", amount: "42.50" }]);
    expect(bank.saved).toBe(1);
    // The real password reached the bank's password field, and only there.
    expect(bank.typed.find((t) => t.target === 'input[name="password"]')?.value).toBe(PASSWORD);

    const steps = run.steps;
    const clicks = steps.filter((s) => s.tool === "click" && JSON.stringify(s.input).includes("Send Payment"));
    expect(clicks.map((c) => Boolean(c.blocked))).toEqual([true, false, true]); // before approval, the one paid click, after (approval used up)
    expect(JSON.stringify(steps.find((s) => s.tool === "fill" && JSON.stringify(s.input).includes("password")))).toContain("{{secret:");

    // Nowhere at rest or in the model's context: db.json, step log, chat events, what the model saw.
    expect(fs.readFileSync(path.join(dir, "db.json"), "utf8")).not.toContain(PASSWORD);
    expect(JSON.stringify(r.seen)).not.toContain(PASSWORD);
    const ask = m.chatEvents(r.runId).find((e) => e.kind === "ask")!;
    expect(ask.answer?.values).toEqual({ username: "demo-user", password: "••••" });
    expect(m.chatEvents(r.runId).some((e) => e.kind === "approval" && e.approvalId)).toBe(true);
    // The run is over: the browser is closed and its secrets are gone from memory.
    expect(bank.closed).toBe(true);
    expect(() => m.resolveSecrets(r.runId, `{{secret:${ask.id}.password}}`)).toThrow(/not available/);
    expect(m.read().sites.some((s) => s.id === "pay-electric-bill")).toBe(true);
  });

  it("registers a new demo account when the human asks for one", async () => {
    const m = await load();
    const bank = new FakeParaBank();
    const r = await startRun(
      m,
      bank,
      [
        {
          tool: "ask_user",
          input: {
            title: "Sign in to ParaBank",
            reason: "Log in, or I can register a demo account.",
            fields: [
              { name: "account", label: "Account", kind: "choice", options: ["I have a ParaBank account", "Register a new demo account"] },
              { name: "username", label: "Username", kind: "text" },
              { name: "password", label: "Password", kind: "text" }, // the model forgot "secret": the loop masks it anyway
            ],
          },
        },
        { tool: "goto", input: { url: "https://parabank.parasoft.com/parabank/register.htm" } },
        ...["#firstName", "#lastName", "#address", "#city", "#state", "#zip", "#phone", "#ssn"].map((t) => ({ tool: "fill", input: { target: t, value: "x" } })),
        (ctx) => ({ tool: "fill", input: { target: "#username", value: (ctx.turns[0].result as any).values.username } }),
        (ctx) => ({ tool: "fill", input: { target: "#password", value: (ctx.turns[0].result as any).values.password } }),
        (ctx) => ({ tool: "fill", input: { target: "#repeatedPassword", value: (ctx.turns[0].result as any).values.password } }),
        { tool: "click", input: { target: 'input[value="Register"]' } },
        { tool: "save_login", input: {} },
        { tool: "finish", input: { success: true, summary: "Registered and signed in." } },
      ],
      "connect",
    );
    const stopHuman = human(m, r.runId, () => ({ action: "submit", values: { account: "Register a new demo account", username: "newbie", password: PASSWORD } }));
    const run = await r.done;
    stopHuman();
    expect(run.status).toBe("succeeded");
    expect(bank.users.get("newbie")).toBe(PASSWORD);
    const ask = m.chatEvents(r.runId).find((e) => e.kind === "ask")!;
    expect(ask.ui!.components.find((c) => c.id === "password")).toMatchObject({ kind: "secret" });
    expect(fs.readFileSync(path.join(dir, "db.json"), "utf8")).not.toContain(PASSWORD);
    expect(JSON.stringify(r.seen)).not.toContain(PASSWORD);
  });
});

describe("stop", () => {
  it('"STOP the bill payment" halts a run that waits on the human, closes the browser, and starts nothing', async () => {
    const m = await load();
    const bank = new FakeParaBank();
    const r = await startRun(m, bank, [login[0], { tool: "click", input: { target: 'input[value="Log In"]' } }]);
    await until(() => m.chatEvents(r.runId).some((e) => e.kind === "ask"));
    const res = await m.handleChatText("STOP the bill payment");
    expect(res.reply).toMatch(/Stopping/);
    const run = await r.done;
    expect(run).toMatchObject({ status: "failed", stopped: true });
    expect(bank.closed).toBe(true);
    expect(bank.clicks).toEqual([]);
    expect(r.calls()).toBe(1); // the model was never asked again
    expect(m.read().runs).toHaveLength(1); // the stop message didn't start a new run
  });

  it("stop during an approval wait denies the approval and nothing is paid", async () => {
    const m = await load();
    const bank = new FakeParaBank();
    bank.loggedIn = true;
    bank.page = "billpay";
    const r = await startRun(m, bank, [...fillBill(), approve42, send]);
    await until(() => m.read().approvals.some((a) => a.status === "pending"));
    await m.handleChatText("cancel");
    const run = await r.done;
    expect(run.stopped).toBe(true);
    expect(m.read().approvals[0]).toMatchObject({ status: "denied", decidedBy: expect.stringMatching(/stopped/) });
    expect(bank.payments).toEqual([]);
    expect(bank.clicks).toEqual([]);
  });

  it("Photon/SMS 'stop' halts the run instead of starting a new one", async () => {
    const m = await load();
    const { handleInboundText } = await import("@/lib/inbound");
    expect(await handleInboundText("STOP the bill payment", "photon")).toBe("Nothing is running.");
    expect(await handleInboundText("don't pay the bill", "photon")).toBe("Nothing is running.");
    expect(m.read().runs).toHaveLength(0);

    const bank = new FakeParaBank();
    const r = await startRun(m, bank, [login[0]]);
    await until(() => m.chatEvents(r.runId).some((e) => e.kind === "ask"));
    expect(await handleInboundText("stop", "photon")).toMatch(/^Stopped/);
    expect((await r.done).stopped).toBe(true);
    expect(m.read().runs).toHaveLength(1);
  });
});

describe("asking the human", () => {
  it("OTP: the code is asked for in the chat at the moment it's needed, masked, and only reaches the page", async () => {
    const m = await load();
    const bank = new FakeParaBank();
    bank.otpRequired = true;
    bank.users.set("demo-user", PASSWORD);
    const r = await startRun(
      m,
      bank,
      [
        ...login.slice(0, 4),
        { tool: "ask_user", input: { title: "Verification code", reason: "ParaBank sent you a code.", fields: [{ name: "code", label: "Verification code", kind: "text" }] } },
        (ctx) => ({ tool: "fill", input: { target: "#otp", value: last(ctx).values.code } }),
        { tool: "observe", input: {} },
        { tool: "click", input: { target: "#verify" } },
        { tool: "finish", input: { success: true, summary: "Signed in." } },
      ],
      "connect",
    );
    const stopHuman = human(m, r.runId, (ev) =>
      ev.ui.components.some((c: any) => c.name === "code") ? { action: "submit", values: { code: "424242" } } : { action: "submit", values: { username: "demo-user", password: PASSWORD } },
    );
    const run = await r.done;
    stopHuman();
    expect(run.status).toBe("succeeded");
    expect(bank.loggedIn).toBe(true);
    const otpAsk = m.chatEvents(r.runId).filter((e) => e.kind === "ask")[1];
    expect(otpAsk.ui!.components.find((c) => c.id === "code")).toMatchObject({ kind: "otp" });
    expect(otpAsk.answer?.values).toEqual({ code: "••••" });
    // After the fill, the OTP box shows the code; the next observation the model got was masked.
    const afterFill = r.seen.find((c) => c.turns.at(-1)?.decision.tool === "observe")!;
    expect(afterFill.page!.fields.find((f) => f.selector === "#otp")!.value).toBe("••••");
    const raw = fs.readFileSync(path.join(dir, "db.json"), "utf8");
    expect(raw).not.toContain("424242");
    expect(JSON.stringify(r.seen)).not.toContain("424242");
    expect(bank.typed.find((t) => t.target === "#otp")?.value).toBe("424242");
  });

  it("a declined ask goes back to the model, and free text typed mid-run reaches it as a note", async () => {
    const m = await load();
    const bank = new FakeParaBank();
    const r = await startRun(m, bank, [
      { tool: "ask_user", input: { title: "Your name", reason: "For the form.", fields: [{ name: "name", label: "Name", kind: "text" }] } },
      (ctx) => ({ tool: "finish", input: { success: false, summary: `declined=${!last(ctx).answered} notes=${ctx.notes.join("|")}` } }),
    ]);
    await until(() => m.chatEvents(r.runId).some((e) => e.kind === "ask"));
    await m.handleChatText("use the checking account please");
    const ask = m.chatEvents(r.runId).find((e) => e.kind === "ask")!;
    expect(m.answerEvent(r.runId, ask.id, "cancel")).toEqual({ ok: true });
    const run = await r.done;
    expect(run.summary).toBe("declined=true notes=use the checking account please");
  });

  it("rejects answers that don't fit the form", async () => {
    const m = await load();
    const bank = new FakeParaBank();
    const r = await startRun(m, bank, [
      { tool: "ask_user", input: { title: "Code", reason: "r", fields: [{ name: "otp", label: "One-time code", kind: "otp" }] } },
    ]);
    await until(() => m.chatEvents(r.runId).some((e) => e.kind === "ask"));
    const ask = m.chatEvents(r.runId).find((e) => e.kind === "ask")!;
    expect(m.answerEvent(r.runId, ask.id, "submit", {})).toMatchObject({ ok: false });
    expect(m.answerEvent(r.runId, ask.id, "submit", { otp: "not a code!" })).toMatchObject({ ok: false });
    expect(m.answerEvent(r.runId, ask.id, "done")).toMatchObject({ ok: false }); // asks have no "done"
    expect(m.answerEvent(r.runId, ask.id, "submit", { otp: "123456" })).toEqual({ ok: true });
    expect(m.answerEvent(r.runId, ask.id, "submit", { otp: "123456" })).toMatchObject({ ok: false, reason: "Already answered." });
    await r.done;
  });
});

describe("no progress", () => {
  const bad: Decision = { tool: "click", input: { target: "#does-not-exist" } };
  const stuckAsk = (m: Awaited<ReturnType<typeof load>>, id: string) => m.chatEvents(id).find((e) => e.kind === "ask" && e.text === "I'm stuck");

  it("makes the agent think again, tells the human in the chat, and keeps going", async () => {
    const m = await load();
    const reflect = vi.fn(async (_ctx: BrainContext, _why: string) => ({ diagnosis: "That button isn't on this page.", plan: "Log in first." }));
    const r = await startRun(m, new FakeParaBank(), [bad, bad, bad, (ctx) => ({ tool: "finish", input: { success: false, summary: ctx.reflection ?? "none" } })], undefined, { reflect });
    const run = await r.done;
    expect(reflect).toHaveBeenCalledTimes(1);
    expect(reflect.mock.calls[0][1]).toMatch(/click #does-not-exist" 3 times/);
    expect(run.summary).toContain("That button isn't on this page. Log in first.");
    expect(m.chatEvents(r.runId).some((e) => e.role === "agent" && e.text === "That button isn't on this page. Log in first.")).toBe(true);
    expect(stuckAsk(m, r.runId)).toBeUndefined();
  });

  it("catches repeats with other steps in between, not only the same step three times in a row", async () => {
    const m = await load();
    const type = (name: string, value: string): Decision => ({ tool: "fill", input: { target: `input[name="${name}"]`, value } });
    const other: Decision = { tool: "click", input: { target: "#nope" } };
    const reflect = vi.fn(async () => ({ diagnosis: "I keep typing the same.", plan: "Click Log In." }));
    const user = type("username", "demo");
    const r = await startRun(m, new FakeParaBank(), [user, other, user, other, user, { tool: "observe", input: {} }, { tool: "finish", input: { success: false, summary: "ok" } }], undefined, { reflect });
    await r.done;
    expect(reflect).toHaveBeenCalledTimes(1);
  });

  it("stops retrying a site that keeps answering with its own error page", async () => {
    const m = await load();
    const bank = new FakeParaBank();
    const observe = bank.observe.bind(bank);
    let broken = false;
    vi.spyOn(bank, "observe").mockImplementation(async () => (broken ? { ...(await observe()), url: "https://parabank.parasoft.com/error", text: "Internal Server Error", fields: [] } : observe()));
    const back: Decision = { tool: "goto", input: { url: "https://parabank.parasoft.com/parabank/index.htm" } };
    const submit = () => ((broken = true), back);
    const retry = () => ((broken = false), back);
    const reflect = vi.fn(async (_ctx: BrainContext, _why: string) => ({ diagnosis: "The bank's server is down.", plan: "Finish and say so." }));
    const r = await startRun(m, bank, [submit, retry, submit, { tool: "finish", input: { success: false, summary: "ok" } }], undefined, { reflect });
    await r.done;
    expect(reflect).toHaveBeenCalledTimes(1);
    expect(reflect.mock.calls[0][1]).toMatch(/its own error page 2 times .*finish with success=false/);
  });

  it("sees a loop that runs over several pages", async () => {
    const m = await load();
    const bank = new FakeParaBank();
    const observe = bank.observe.bind(bank);
    let at = "a";
    vi.spyOn(bank, "observe").mockImplementation(async () => ({ ...(await observe()), url: `https://parabank.parasoft.com/${at}`, fields: [] }));
    vi.spyOn(bank, "goto").mockImplementation(async (u) => ((at = u.slice(-1)), { success: true }));
    const go = (p: string): Decision => ({ tool: "goto", input: { url: `https://parabank.parasoft.com/${p}` } });
    const reflect = vi.fn(async (_ctx: BrainContext, _why: string) => ({ diagnosis: "Going in circles.", plan: "Stop." }));
    const r = await startRun(m, bank, [go("b"), go("a"), go("b"), go("a"), go("b"), go("a"), go("b"), { tool: "finish", input: { success: false, summary: "ok" } }], undefined, { reflect });
    await r.done;
    expect(reflect).toHaveBeenCalledTimes(1);
  });

  it("leaves a run that moves forward alone", async () => {
    const m = await load();
    const reflect = vi.fn(async () => ({ diagnosis: "", plan: "" }));
    const steps = ["a", "b", "c", "d", "e", "f"].map((v): Decision => ({ tool: "fill", input: { target: 'input[name="username"]', value: v } }));
    const r = await startRun(m, new FakeParaBank(), [...steps, { tool: "finish", input: { success: false, summary: "ok" } }], undefined, { reflect });
    await r.done;
    expect(reflect).not.toHaveBeenCalled();
  });

  it("asks the human only when thinking again twice didn't help, and passes their hint to the model", async () => {
    const m = await load();
    const r = await startRun(m, new FakeParaBank(), [...Array(9).fill(bad), (ctx: BrainContext) => ({ tool: "finish", input: { success: false, summary: ctx.notes.join(" ") } })]);
    await until(() => Boolean(stuckAsk(m, r.runId)));
    expect(r.calls()).toBe(9);
    const ask = stuckAsk(m, r.runId)!;
    expect(ask.ui!.actions.map((a) => a.label)).toEqual(["Carry on", "Stop the run"]);
    m.answerEvent(r.runId, ask.id, "submit", { hint: "use the Log In button" });
    expect((await r.done).summary).toContain("use the Log In button");
  });

  it("keeps the question to the human short, however long the agent's own diagnosis is", async () => {
    const m = await load();
    const reflect = vi.fn(async () => ({ diagnosis: "long ".repeat(200), plan: "Try again." }));
    const r = await startRun(m, new FakeParaBank(), Array(10).fill(bad), undefined, { reflect });
    await until(() => Boolean(stuckAsk(m, r.runId)));
    m.answerEvent(r.runId, stuckAsk(m, r.runId)!.id, "cancel");
    expect((await r.done).stopped).toBe(true);
  });

  it("says when a click that reported success changed nothing", async () => {
    const m = await load();
    const bank = new FakeParaBank();
    vi.spyOn(bank, "click").mockResolvedValue({ success: true, message: "Clicked." });
    vi.spyOn(bank, "labelFor").mockResolvedValue("Features");
    const r = await startRun(m, bank, [{ tool: "click", input: { target: "#x" } }, { tool: "finish", input: { success: false, summary: "ok" } }]);
    await r.done;
    expect(last(r.seen[1]).message).toMatch(/Nothing in the page's text or elements changed/);
  });

  it("a fill aimed at a field that isn't there is blocked at once, with the closest real field", async () => {
    const m = await load();
    const bank = new FakeParaBank();
    const r = await startRun(m, bank, [{ tool: "fill", input: { target: "#login\\.username", value: "x" } }, { tool: "finish", input: { success: false, summary: "done" } }]);
    await r.done;
    const step = m.read().runs.find((x) => x.id === r.runId)!.steps.find((s) => s.tool === "fill")!;
    expect(step.output).toMatchObject({ blocked: true });
    expect(String((step.output as { message: string }).message)).toMatch(/No field matches .*Did you mean .*username/);
  });

  it("'Stop the run' on the stuck card stops it", async () => {
    const m = await load();
    const bank = new FakeParaBank();
    const r = await startRun(m, bank, Array(10).fill(bad));
    await until(() => m.chatEvents(r.runId).some((e) => e.text === "I'm stuck"));
    m.answerEvent(r.runId, m.chatEvents(r.runId).find((e) => e.text === "I'm stuck")!.id, "cancel");
    expect((await r.done).stopped).toBe(true);
  });
});

describe("CAPTCHA hand-off", () => {
  it("pauses, hands the live view to the human, never asks the model, and resumes when the human is done", async () => {
    const m = await load();
    const bank = new FakeParaBank();
    bank.captcha = true;
    const r = await startRun(m, bank, [{ tool: "finish", input: { success: true, summary: "Past the check." } }], "connect");
    await until(() => m.chatEvents(r.runId).some((e) => e.kind === "handoff"));
    expect(r.calls()).toBe(0); // the model hasn't seen the CAPTCHA page
    expect(m.read().runs[0].status).toBe("waiting_input");
    // "Done" while the CAPTCHA is still there: the loop looks again and hands off again.
    const first = m.chatEvents(r.runId).find((e) => e.kind === "handoff")!;
    expect(first.ui!.components.some((c) => c.component === "LiveViewButton")).toBe(true);
    m.answerEvent(r.runId, first.id, "done");
    await until(() => m.chatEvents(r.runId).filter((e) => e.kind === "handoff").length === 2);
    expect(r.calls()).toBe(0);
    bank.solveCaptcha(); // the human solves it in the live view
    const second = m.chatEvents(r.runId).filter((e) => e.kind === "handoff")[1];
    m.answerEvent(r.runId, second.id, "done");
    const run = await r.done;
    expect(run.status).toBe("succeeded");
    expect(r.calls()).toBe(1);
    expect(r.seen[0].page!.url).not.toContain("challenge");
  });

  it("'Stop the run' on the hand-off card stops it", async () => {
    const m = await load();
    const bank = new FakeParaBank();
    bank.captcha = true;
    const r = await startRun(m, bank, []);
    await until(() => m.chatEvents(r.runId).some((e) => e.kind === "handoff"));
    const h = m.chatEvents(r.runId).find((e) => e.kind === "handoff")!;
    m.answerEvent(r.runId, h.id, "cancel");
    expect((await r.done).stopped).toBe(true);
    expect(bank.closed).toBe(true);
  });

  it("has no tool that solves CAPTCHAs, and Notte's solver is off", async () => {
    const { toolSchemas } = await load();
    expect(Object.keys(toolSchemas).filter((k) => /captcha/i.test(k))).toEqual([]);
    expect(fs.readFileSync(path.resolve(__dirname, "../lib/notte.ts"), "utf8")).toMatch(/solve_captchas: false/);
  });
});

describe("the approval gate still holds", () => {
  const onBillPay = () => {
    const b = new FakeParaBank();
    b.loggedIn = true;
    b.page = "billpay";
    return b;
  };

  it("denies an over-limit payment without asking anyone, and the Pay click stays blocked", async () => {
    const m = await load();
    const bank = onBillPay();
    const r = await startRun(m, bank, [...fillBill("75.00"), { tool: "request_approval", input: { action: "bill payment", payee: "Bay Power & Light", amountUsd: 75, reason: "r" } }, send]);
    const run = await r.done;
    expect(m.read().approvals[0]).toMatchObject({ status: "denied", decidedBy: expect.stringMatching(/per-payment limit/) });
    expect(m.chatEvents(r.runId).some((e) => e.kind === "approval")).toBe(false); // nobody was asked
    expect(run.steps.at(-2)).toMatchObject({ tool: "click", blocked: true });
    expect(bank.payments).toEqual([]);
  });

  it("an approval covers one payee and amount: changing the amount after approval blocks the click", async () => {
    const m = await load();
    const bank = onBillPay();
    const r = await startRun(m, bank, [...fillBill(), approve42, { tool: "fill", input: { target: 'input[name="amount"]', value: "49.99" } }, send]);
    const stopApprover = approveWhenAsked(m);
    const run = await r.done;
    stopApprover();
    const click = run.steps.find((s) => s.tool === "click")!;
    expect(click).toMatchObject({ blocked: true });
    expect(JSON.stringify(click.output)).toMatch(/no longer matches/);
    expect(m.read().approvals[0].used).toBeFalsy();
    expect(bank.payments).toEqual([]);
  });

  it("refuses an approval for a payee that isn't on the page", async () => {
    const m = await load();
    const bank = onBillPay();
    const r = await startRun(m, bank, [...fillBill(), { tool: "request_approval", input: { action: "bill payment", payee: "Evil Corp", amountUsd: 42.5, reason: "r" } }, send]);
    const run = await r.done;
    expect(run.steps.find((s) => s.tool === "request_approval")!.output).toMatchObject({ approved: false });
    expect(m.read().approvals).toHaveLength(0);
    expect(bank.payments).toEqual([]);
  });

  it("a denied approval means no payment", async () => {
    const m = await load();
    const bank = onBillPay();
    const r = await startRun(m, bank, [...fillBill(), approve42, send]);
    const stop = approveWhenAsked(m, false);
    await r.done;
    stop();
    expect(bank.payments).toEqual([]);
  });

  it("won't type a password the model made up, and won't leave the site", async () => {
    const m = await load();
    const bank = new FakeParaBank();
    const r = await startRun(m, bank, [
      { tool: "fill", input: { target: 'input[name="password"]', value: "guess123" } },
      { tool: "goto", input: { url: "https://evil.example/phish" } },
      { tool: "finish", input: { success: false, summary: "blocked" } },
    ]);
    const run = await r.done;
    expect(run.steps.map((s) => Boolean(s.blocked))).toEqual([true, true, false]);
    expect(bank.typed).toEqual([]);
  });
});

describe("traceroot", () => {
  it("records a reason span and a tool span per step, human steps, and never a secret", async () => {
    const spans: Array<{ name?: string; type?: string; metadata?: unknown; args: unknown[] }> = [];
    const meta: unknown[] = [];
    vi.doMock("@/lib/tracing", () => ({
      initTracing: () => {},
      flushTraces: async () => {},
      getCurrentTraceId: () => "trace_test",
      tracingActive: () => true,
      traceUrl: async () => undefined,
      updateCurrentTrace: () => {},
      updateCurrentSpan: (a: unknown) => meta.push(a),
      observe: async (opts: { name?: string; type?: string; metadata?: unknown }, fn: (...a: unknown[]) => unknown, ...args: unknown[]) => {
        spans.push({ ...opts, args });
        return fn(...args);
      },
    }));
    const m = await load();
    const bank = new FakeParaBank();
    bank.users.set("demo-user", PASSWORD);
    const r = await startRun(m, bank, [...login, { tool: "finish", input: { success: true, summary: "ok" } }], "connect");
    const stop = human(m, r.runId, () => ({ action: "submit", values: { username: "demo-user", password: PASSWORD } }));
    await r.done;
    stop();
    const names = spans.map((x) => x.name);
    expect(names[0]).toBe("chat.connect");
    expect(names.filter((n) => n === "react.reason")).toHaveLength(6);
    expect(names).toEqual(expect.arrayContaining(["tool.ask_user", "tool.fill", "tool.click", "tool.save_login", "tool.finish"]));
    expect(meta).toEqual(expect.arrayContaining([expect.objectContaining({ metadata: expect.objectContaining({ human: "ask", answer: "submit" }) })]));
    expect(JSON.stringify(spans)).not.toContain(PASSWORD);
    expect(JSON.stringify(meta)).not.toContain(PASSWORD);
    vi.doUnmock("@/lib/tracing");
  });
});

describe("parallel runs", () => {
  it("refuses a run past MAX_PARALLEL_RUNS", async () => {
    const m = await load();
    const bank = new FakeParaBank();
    const r = await startRun(m, bank, [login[0]]);
    await until(() => m.chatEvents(r.runId).some((e) => e.kind === "ask"));
    process.env.MAX_PARALLEL_RUNS = "1";
    try {
      expect(m.startChatRun("pay-bill", {}).reason).toMatch(/already going, the most I run at once/);
    } finally {
      delete process.env.MAX_PARALLEL_RUNS;
    }
    await m.requestStop(r.runId, "test");
    await r.done;
  });
});
