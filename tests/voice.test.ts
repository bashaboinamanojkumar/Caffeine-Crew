// Phone calls (lib/voice.ts): ElevenLabs' custom-LLM requests become turns in the same inbound pipeline.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Plan } from "@/lib/router";

beforeEach(() => {
  vi.resetModules();
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "voice-"));
  process.env.MAX_PER_PAYMENT_USD = "100";
  process.env.MAX_DAILY_USD = "200";
  process.env.PHOTON_MOCK = "1";
  process.env.PRIMITIVE_MOCK = "1";
  process.env.NOTIFY_EMAIL = "owner@example.com";
  process.env.OWNER_PHONE = "+1 (415) 555-0100";
  process.env.VOICE_LLM_SECRET = "s3cret";
  delete process.env.VOICE_ALLOW_BROWSER_TESTS;
  delete process.env.PHOTON_SPACE_ID;
});

const load = async () => ({
  ...(await import("@/lib/store")),
  ...(await import("@/lib/wallet")),
  ...(await import("@/lib/purchases")),
  ...(await import("@/lib/conversations")),
  ...(await import("@/lib/react-agent/chat")),
  ...(await import("@/lib/voice")),
});

function fakeVault() {
  let card: unknown;
  return {
    async create() { return "v1"; },
    async addLogin() {},
    async deleteLogin() {},
    async setCard(_v: string, c: unknown) { card = c; },
    async getCard() { return card as never; },
    async deleteCard() { card = undefined; },
  };
}

const noBrowser = { openBrowser: async () => { throw new Error("no browser in tests"); }, learn: false };
const stripePlan: Plan = {
  kind: "web_task",
  title: "Buy the cream on the Stripe demo",
  startUrl: "https://checkout.stripe.dev/checkout",
  instructions: "Pay for the item in the demo checkout with the Wallet card.",
  isPurchase: true,
  merchant: "Stripe demo store",
  amountUsd: 28.8,
};

/** What ElevenLabs sends for a caller's turn: our prompt with its variables filled in, then the dialogue. */
const request = (caller: string, call: string, ...said: string[]) => ({
  model: "personal-agent",
  stream: true,
  messages: [
    { role: "system", content: `You are the user's personal agent on a phone call. [caller=${caller}] [call=${call}]` },
    { role: "assistant", content: "Hi, it's your agent. What can I do for you?" },
    ...said.flatMap((s, i) => (i < said.length - 1 ? [{ role: "user", content: s }, { role: "assistant", content: "ok" }] : [{ role: "user", content: s }])),
  ],
});

describe("voice requests", () => {
  it("reads the caller, the call and the newest utterance from a custom-LLM request", async () => {
    const { parseVoiceRequest } = await load();
    expect(parseVoiceRequest(request("+14155550100", "conv_1", "hello", "pay my bill"))).toEqual({
      callId: "conv_1",
      caller: "+14155550100",
      text: "pay my bill",
      turn: 2,
      heard: ["Hi, it's your agent. What can I do for you?", "ok"],
    });
    // Variables ElevenLabs couldn't fill (a browser test has no caller ID) don't count as a caller.
    expect(parseVoiceRequest(request("{{system__caller_id}}", "conv_2", "hi"))?.caller).toBeUndefined();
    expect(parseVoiceRequest({ messages: [{ role: "system", content: "x" }] })).toBeUndefined();
  });

  it("turns spoken amounts and questions into what the text parsers expect", async () => {
    const { normalizeSpeech } = await load();
    expect(normalizeSpeech("Fifty dollars.")).toBe("$50");
    expect(normalizeSpeech("seventy-five bucks")).toBe("$75");
    expect(normalizeSpeech("Pay my electric bill, up to a hundred and twenty dollars")).toBe("Pay my electric bill, up to $120");
    expect(normalizeSpeech("Buy it, limit 40 dollars")).toBe("Buy it, limit $40");
    expect(normalizeSpeech("What's the status?")).toBe("status");
    expect(normalizeSpeech("Register me at a bank")).toBe("Register me at a bank");
  });

  it("only our ElevenLabs agent may call the endpoint, and only signed webhooks count", async () => {
    const { voiceAuthorized, verifyElevenLabsSignature } = await load();
    expect(voiceAuthorized(new Headers({ "x-voice-secret": "s3cret" }))).toBe(true);
    expect(voiceAuthorized(new Headers({ authorization: "Bearer s3cret" }))).toBe(true);
    expect(voiceAuthorized(new Headers({ "x-voice-secret": "nope" }))).toBe(false);
    expect(voiceAuthorized(new Headers())).toBe(false);
    expect(voiceAuthorized(new Headers({ "x-voice-secret": "" }), "")).toBe(false);
    const body = '{"type":"post_call_transcription"}';
    const t = Math.floor(Date.now() / 1000);
    const sig = `t=${t},v0=${createHmac("sha256", "whsec").update(`${t}.${body}`).digest("hex")}`;
    expect(verifyElevenLabsSignature("whsec", sig, body)).toBe(true);
    expect(verifyElevenLabsSignature("whsec", sig, body + " ")).toBe(false);
    expect(verifyElevenLabsSignature("other", sig, body)).toBe(false);
  });
});

describe("the custom-LLM endpoint", () => {
  it("answers ElevenLabs in OpenAI's streaming format, and refuses anyone without the secret", async () => {
    const { POST } = await import("@/app/api/voice/llm/[[...path]]/route");
    const post = (body: unknown, secret?: string) =>
      POST(new Request("http://x/api/voice/llm/chat/completions", { method: "POST", headers: { "content-type": "application/json", ...(secret ? { "x-voice-secret": secret } : {}) }, body: JSON.stringify(body) }));
    expect((await post(request("+14155550100", "c9", "status"))).status).toBe(401);
    expect((await post(request("+14155550100", "c9", "status"), "wrong")).status).toBe(401);

    const res = await post(request("+14155550100", "c9", "What's the status?"), "s3cret");
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const sse = await res.text();
    const chunks = sse.split("\n\n").filter(Boolean);
    expect(chunks.at(-1)).toBe("data: [DONE]");
    const parsed = chunks.slice(0, -1).map((c) => JSON.parse(c.replace(/^data: /, "")));
    expect(parsed.map((c) => c.choices[0].delta.content ?? "").join("")).toMatch(/No runs yet/);
    expect(parsed.at(-1).choices[0].finish_reason).toBe("stop");

    const json = await (await post({ ...request("+14155550100", "c9", "status"), stream: false }, "s3cret")).json();
    expect(json.choices[0].message.content).toMatch(/No runs yet|Last run/);
  });
});

describe("a phone call", () => {
  it("answers the same words asked twice with one real answer, done once; new words are a new request", async () => {
    const m = await load();
    let calls = 0;
    const planner = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 50));
      return { kind: "help", reply: "Hello! How can I help you today?" } as Plan;
    };
    const turn = (text: string) => m.voiceTurn({ callId: "call_c", caller: "+14155550100", text, turn: 1 }, { planner });
    // A retry arrives before the first answer is ready: same answer, the agent asked once.
    const [first, second] = await Promise.all([turn("Just say hello."), turn("Just say hello.")]);
    expect(second).toBe(first);
    expect(first).toMatch(/Hello! How can I help/);
    expect(calls).toBe(1);
    expect(m.read().chat.filter((e) => e.role === "user")).toHaveLength(1);
    // Once it's done, a late repeat still gets the answer, not a filler.
    expect(await turn("Just say hello.")).toBe(first);
    // The caller said more in the same turn: that is acted on, not swallowed.
    await turn("Just say hello. Hello.");
    expect(calls).toBe(2);
  });

  it("obeys only the owner's own number", async () => {
    const m = await load();
    expect(await m.voiceTurn({ callId: "c1", caller: "+19995550000", text: "pay my bill", turn: 1 })).toMatch(/only take calls from the person I work for/);
    expect(await m.voiceTurn({ callId: "c2", text: "pay my bill", turn: 1 })).toMatch(/can't see your number/);
    expect(m.read().conversations).toHaveLength(0);
    process.env.VOICE_ALLOW_BROWSER_TESTS = "1";
    expect(await m.voiceTurn({ callId: "c3", text: "status", turn: 1 })).toMatch(/No runs yet/);
  });

  it("starts a purchase within a spoken limit, and never takes a payment approval by voice", async () => {
    const m = await load();
    m.setVaultApiForTests(fakeVault());
    await m.setCard({ holder: "Test Holder", number: "4242424242424242", exp: "12/30", cvv: "123" });
    const deps = { planner: async () => stripePlan, runDeps: noBrowser };
    const turn = (text: string, n: number) => m.voiceTurn({ callId: "call_a", caller: "4155550100", text, turn: n }, deps);

    const said = await turn("Buy the cream on the Stripe demo store, up to thirty five dollars", 1);
    expect(said).toMatch(/Limit set: up to \$35.00/);
    const conv = m.read().conversations.find((c) => c.spaceId === "call_a")!;
    expect(conv.channel).toBe("voice");
    expect(m.read().purchases[0]).toMatchObject({ limitUsd: 35, conversationId: conv.id });
    // ElevenLabs retried the same turn: same answer, nothing done twice.
    expect(await turn("Buy the cream on the Stripe demo store, up to thirty five dollars", 1)).toBe(said);
    expect(m.read().purchases).toHaveLength(1);

    // An approval waiting: "yes" on the phone is refused; the app or a text decides.
    m.update((db) => {
      db.approvals.push({ id: "apr_123456", runId: "r", action: "pay", payee: "Stripe demo store", amountUsd: 28.8, reason: "demo", status: "pending", createdAt: new Date().toISOString() });
    });
    expect(await turn("Yes", 2)).toMatch(/don't take payment approvals over the phone/);
    expect(m.read().approvals[0].status).toBe("pending");
    m.setVaultApiForTests(undefined);
  });

  it("speaks what happened since the last turn, and texts what the caller missed after hanging up", async () => {
    const m = await load();
    process.env.VOICE_ALLOW_BROWSER_TESTS = "1";
    await m.voiceTurn({ callId: "call_b", text: "status", turn: 1 });
    const conv = m.read().conversations.find((c) => c.spaceId === "call_b")!;
    const sent = () => m.read().messages.filter((x) => x.direction === "out").length;
    const before = sent();
    // The run posts while the caller is quiet: nothing is texted during a live call. Its step narration
    // stays on the screen; its status is said on the next turn, even when that turn is just noise.
    m.postEvent({ conversationId: conv.id, runId: "run_1", role: "agent", kind: "text", text: "Reloading the page." });
    m.postEvent({ conversationId: conv.id, runId: "run_1", role: "agent", kind: "status", text: "Opening the store. Watch it live." });
    expect(sent()).toBe(before);
    const said = await m.voiceTurn({ callId: "call_b", text: "...", turn: 2 });
    expect(said).toMatch(/Opening the store/);
    expect(said).not.toMatch(/Reloading/);
    // ElevenLabs dropped that answer (the caller spoke over it): it is said again next turn.
    expect(await m.voiceTurn({ callId: "call_b", text: "any update?", turn: 3, heard: ["Hi, it's your agent.", "One moment..."] })).toMatch(/Opening the store/);
    // Once the dialogue shows it was spoken (even cut short), it isn't repeated.
    expect(await m.voiceTurn({ callId: "call_b", text: "status please", turn: 4, heard: ["Opening the store. Watch..."] })).not.toMatch(/Opening the store/);
    // Silence with nothing new: the agent says nothing (not "sorry" every few seconds).
    expect(await m.voiceTurn({ callId: "call_b", text: "...", turn: 5 })).toBe(m.QUIET);

    m.postEvent({ conversationId: conv.id, runId: "run_1", role: "agent", kind: "status", text: "Paid $28.80." });
    await m.endCall("call_b");
    expect(m.getConversation(conv.id)?.callEndedAt).toBeDefined();
    const out = m.read().messages.filter((x) => x.direction === "out");
    expect(out.length).toBe(before + 1);
    expect(out.at(-1)?.text).toMatch(/Paid \$28.80/);
    // After the call, new events go by text right away.
    m.postEvent({ conversationId: conv.id, role: "agent", kind: "status", text: "Receipt saved." });
    // The relay sends in the background: give it up to a second under a loaded test run.
    await vi.waitFor(() => expect(m.read().messages.filter((x) => x.direction === "out").at(-1)?.text).toMatch(/Receipt saved/), { timeout: 1000 });
  });
});
