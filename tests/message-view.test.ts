// The inbox message drawer: what a message was and what the agent did about it (lib/message-view.ts),
// and the read model behind it (messageDetail in lib/inbox.ts).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { canTrust, handling, isPlaceholderSender, splitMessage, testWebhookSource, urlsIn, type MessageLike } from "@/lib/message-view";

/** Primitive's "Send test webhook", as it lands in the store (subject, then the body). */
const PRIMITIVE_TEST: MessageLike = {
  channel: "email",
  direction: "in",
  from: "sender@example.com",
  subject: "Test Webhook from Primitive",
  text: "Test Webhook from Primitive\nThis is a test webhook to verify your endpoint is working correctly.",
  untrusted: true,
};
const inbound = (x: Partial<MessageLike> = {}): MessageLike => ({ channel: "email", direction: "in", from: "me@mine.dev", text: "Pay my bill\npay it", conversationId: "conv_1", ...x });

describe("test webhook detection", () => {
  it("labels Primitive's test webhook as a test, not a stranger's request", () => {
    expect(testWebhookSource(PRIMITIVE_TEST)).toBe("Primitive");
    expect(handling(PRIMITIVE_TEST)).toMatchObject({ kind: "test", label: "Test message from Primitive", tone: "gray" });
    // Older messages have no separate subject: it's the first line.
    expect(testWebhookSource({ ...PRIMITIVE_TEST, subject: undefined })).toBe("Primitive");
    expect(testWebhookSource({ ...PRIMITIVE_TEST, from: "Primitive <noreply@primitive.dev>" })).toBe("Primitive");
  });

  it("isn't fooled by the words alone", () => {
    // A real stranger who writes "test webhook" is still a stranger.
    expect(testWebhookSource({ ...PRIMITIVE_TEST, from: "mallory@evil.io" })).toBeUndefined();
    expect(handling({ ...PRIMITIVE_TEST, from: "mallory@evil.io" }).kind).toBe("ignored");
    // Your own email about a test webhook is your request.
    expect(testWebhookSource({ ...PRIMITIVE_TEST, untrusted: false, conversationId: "c" })).toBeUndefined();
    // Placeholder sender, but not about a webhook test: just ignored.
    expect(testWebhookSource({ ...PRIMITIVE_TEST, subject: "Hello", text: "Hello\nwire me $500" })).toBeUndefined();
    // Only email.
    expect(testWebhookSource({ ...PRIMITIVE_TEST, channel: "photon" })).toBeUndefined();
  });
});

describe("trust and status mapping", () => {
  it("a stranger is ignored and can be trusted; a test or placeholder sender can't", () => {
    const stranger = inbound({ from: "Pat <pat@pats.org>", untrusted: true, conversationId: undefined });
    expect(handling(stranger)).toMatchObject({ kind: "ignored", label: "Ignored: sender isn't you", tone: "orange" });
    expect(canTrust(stranger)).toBe(true);
    expect(canTrust(PRIMITIVE_TEST)).toBe(false);
    expect(canTrust({ ...stranger, from: "bob@example.org" })).toBe(false);
    expect(canTrust(inbound())).toBe(false);
    expect(canTrust({ ...stranger, direction: "out" })).toBe(false);
  });

  it("placeholder senders are the RFC 2606 example domains", () => {
    for (const a of ["sender@example.com", "Sender <x@mail.example.net>", "a@example.org", "a@shop.test", "a@x.invalid"]) expect(isPlaceholderSender(a)).toBe(true);
    for (const a of ["me@gmail.com", "a@notexample.com", "a@example.co", undefined]) expect(isPlaceholderSender(a)).toBe(false);
  });

  it("a message from you shows what the agent did next", () => {
    expect(handling(inbound(), { run: { status: "running" } })).toMatchObject({ kind: "running", label: "Started a run", tone: "blue" });
    expect(handling(inbound(), { run: { status: "running" }, approvalPending: true })).toMatchObject({ label: "Waiting for your approval", tone: "orange" });
    expect(handling(inbound(), { run: { status: "waiting_approval" } }).kind).toBe("waiting_approval");
    expect(handling(inbound(), { run: { status: "waiting_input" } })).toMatchObject({ label: "Waiting for you", tone: "orange" });
    expect(handling(inbound(), { purchaseStatus: "needs_limit" }).kind).toBe("waiting_you");
    expect(handling(inbound(), { purchaseStatus: "needs_payment_method" }).kind).toBe("waiting_you");
    expect(handling(inbound(), { run: { status: "succeeded" }, replied: true })).toMatchObject({ label: "Done", tone: "green" });
    expect(handling(inbound(), { run: { status: "failed" } })).toMatchObject({ label: "Failed", tone: "red" });
    expect(handling(inbound(), { run: { status: "failed", stopped: true } })).toMatchObject({ label: "Stopped", tone: "gray" });
    expect(handling(inbound(), { purchaseStatus: "cancelled" }).kind).toBe("stopped");
    expect(handling(inbound(), { replied: true })).toMatchObject({ label: "Replied", tone: "green" });
    expect(handling(inbound())).toMatchObject({ label: "Received", tone: "gray" });
    expect(handling(inbound({ conversationId: undefined })).kind).toBe("kept");
  });

  it("the agent's own messages say whether they were sent", () => {
    expect(handling(inbound({ direction: "out" })).kind).toBe("sent");
    expect(handling(inbound({ direction: "out", mocked: true }))).toMatchObject({ label: "Mock, not sent" });
  });
});

describe("message text", () => {
  it("splits an email into subject and body", () => {
    expect(splitMessage({ channel: "email", subject: "Hi", text: "Hi\nline 1\nline 2" })).toEqual({ subject: "Hi", body: "line 1\nline 2" });
    expect(splitMessage({ channel: "email", subject: "", text: "no subject\nhere" })).toEqual({ subject: undefined, body: "no subject\nhere" });
    expect(splitMessage({ channel: "email", text: "Old\nbody" })).toEqual({ subject: "Old", body: "body" });
    expect(splitMessage({ channel: "photon", text: "a\nb" })).toEqual({ body: "a\nb" });
  });

  it("finds links without making them anything but text", () => {
    expect(urlsIn("see https://evil.io/login?x=1 and (http://a.b/c) https://evil.io/login?x=1")).toEqual(["https://evil.io/login?x=1", "http://a.b/c"]);
    expect(urlsIn("<a href=x>no scheme</a>")).toEqual([]);
  });
});

describe("messageDetail", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "msgview-"));
    process.env.PHOTON_MOCK = "1";
    process.env.PRIMITIVE_MOCK = "1";
    process.env.PRIMITIVE_FROM = "agent@agent.dev";
    process.env.NOTIFY_EMAIL = "owner@mine.dev";
  });
  const load = async () => ({ ...(await import("@/lib/inbound")), ...(await import("@/lib/inbox")), ...(await import("@/lib/store")) });

  it("opens Primitive's test webhook as a test with no trust button, body as text", async () => {
    const { handleInbound, messageDetail, feeds, read } = await load();
    const r = await handleInbound({
      channel: "email",
      from: "sender@example.com",
      subject: "Test Webhook from Primitive",
      text: "This is a test webhook to verify your endpoint is working correctly. <script>alert(1)</script> https://x.io/a",
    });
    expect(r).toEqual({ ignored: "untrusted" });
    const m = read().messages.at(-1)!;
    const d = messageDetail(m.id)!;
    expect(d.handling.kind).toBe("test");
    expect(d.test).toBe(true);
    expect(d.canTrust).toBe(false);
    expect(d.conversation).toBeUndefined();
    expect(d.message).toMatchObject({ from: "sender@example.com", to: "agent@agent.dev", subject: "Test Webhook from Primitive", untrusted: true });
    expect(d.message.body).toContain("<script>alert(1)</script>");
    expect(d.links).toEqual(["https://x.io/a"]);
    expect(feeds().email[0]).toMatchObject({ id: m.id, status: { kind: "test" }, canTrust: false });
    expect(messageDetail("msg_nope")).toBeUndefined();
  });

  it("a request from you links to its conversation and the agent's reply", async () => {
    const { handleInbound, messageDetail, feeds, read } = await load();
    const r = await handleInbound({ channel: "email", from: "Owner <owner@mine.dev>", subject: "hi", text: "status" });
    expect(r.conversationId).toBeDefined();
    const m = read().messages.find((x) => x.direction === "in")!;
    const d = messageDetail(m.id)!;
    expect(d.conversation?.id).toBe(r.conversationId);
    expect(d.canTrust).toBe(false);
    expect(d.message).toMatchObject({ subject: "hi", body: "status", to: "agent@agent.dev" });
    expect(["received", "replied"]).toContain(d.handling.kind);
    expect(feeds().email.find((x) => x.id === m.id)?.status.kind).toBe(d.handling.kind);
  });
});
