// What a message on the agent's email or SMS channel was, and what the agent did about it: the status pill
// and the detail drawer on the home page (app/MessageDrawer.tsx). Pure functions, so they're easy to test.
//
// The label only describes what happened. It never changes trust: lib/inbound.ts already decided that.

export type MessageLike = {
  channel: string;
  direction: "in" | "out";
  text: string;
  from?: string;
  subject?: string;
  untrusted?: boolean;
  mocked?: boolean;
  conversationId?: string;
};

/** What happened in the message's conversation after it arrived (lib/inbox.ts works it out). */
export type HandlingContext = {
  run?: { status: string; stopped?: boolean };
  approvalPending?: boolean;
  purchaseStatus?: string;
  /** The agent wrote back in this conversation after the message. */
  replied?: boolean;
};

export type Tone = "orange" | "blue" | "green" | "red" | "gray";
export type HandlingKind =
  | "test"
  | "ignored"
  | "sent"
  | "not_sent"
  | "kept"
  | "waiting_approval"
  | "waiting_you"
  | "running"
  | "done"
  | "failed"
  | "stopped"
  | "replied"
  | "received";
export type Handling = { kind: HandlingKind; label: string; tone: Tone; detail: string };

const addressOf = (from = "") => (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();

/** Addresses no real person owns (RFC 2606 example domains). Test tools send from these, so never trust one. */
export function isPlaceholderSender(from?: string): boolean {
  const domain = addressOf(from).split("@")[1] ?? "";
  return /(^|\.)example\.(com|org|net)$/.test(domain) || /\.(test|example|invalid)$/.test(domain);
}

/** Subject and body of a stored message. Email is stored as "subject\nbody" (lib/inbound.ts, sendEmail). */
export function splitMessage(m: Pick<MessageLike, "channel" | "text" | "subject">): { subject?: string; body: string } {
  if (m.subject !== undefined) {
    const body = m.text.startsWith(`${m.subject}\n`) ? m.text.slice(m.subject.length + 1) : m.text;
    return { subject: m.subject || undefined, body };
  }
  if (m.channel !== "email") return { body: m.text };
  const nl = m.text.indexOf("\n");
  if (nl < 0) return { body: m.text };
  return { subject: m.text.slice(0, nl).trim() || undefined, body: m.text.slice(nl + 1) };
}

/**
 * Primitive's "Send test webhook" (and similar endpoint checks): an email about a test webhook from a
 * placeholder sender, or from Primitive itself. Only an ignored message counts: if you write "test webhook"
 * from your own address, it's your request and is shown as one.
 */
export function testWebhookSource(m: MessageLike): "Primitive" | undefined {
  if (m.channel !== "email" || m.direction !== "in" || !m.untrusted) return undefined;
  const { subject = "", body } = splitMessage(m);
  const about = /\btest webhook\b/i.test(subject) || /\btest webhook\b/i.test(body) || /verify your (webhook |endpoint)/i.test(body);
  if (!about) return undefined;
  const from = addressOf(m.from);
  if (isPlaceholderSender(from) || /(^|[@.])primitive\.dev$/.test(from)) return "Primitive";
  return undefined;
}

/** "Trust sender" only for a real stranger: never a test message, never a placeholder address anyone can use. */
export function canTrust(m: MessageLike): boolean {
  return Boolean(m.direction === "in" && m.untrusted && m.from && !testWebhookSource(m) && !isPlaceholderSender(m.from));
}

/** URLs in untrusted text, so the page can say they're there without making them clickable. */
export function urlsIn(text: string): string[] {
  return [...new Set(text.match(/\bhttps?:\/\/[^\s<>"')\]]+/gi) ?? [])].slice(0, 10);
}

/** The one status pill for a message: what the agent did about it. */
export function handling(m: MessageLike, ctx: HandlingContext = {}): Handling {
  if (m.direction === "out")
    return m.mocked
      ? { kind: "not_sent", label: "Mock, not sent", tone: "gray", detail: "This channel is in mock mode, so the agent kept this reply here instead of sending it." }
      : { kind: "sent", label: "Sent by the agent", tone: "blue", detail: "The agent sent this reply on the channel you used." };

  const test = testWebhookSource(m);
  if (test)
    return {
      kind: "test",
      label: `Test message from ${test}`,
      tone: "gray",
      detail: `${test} sent this to check that the webhook reaches the agent. It did. It isn't a request, so the agent did nothing with it.`,
    };
  if (m.untrusted)
    return {
      kind: "ignored",
      label: "Ignored: sender isn't you",
      tone: "orange",
      detail: "Only addresses and numbers in your Avatar can give the agent tasks. It didn't reply and did nothing with this message.",
    };
  if (!m.conversationId)
    return { kind: "kept", label: "Kept for the agent", tone: "gray", detail: "Saved in the agent's inbox (receipts, one-time codes). It isn't a request." };

  const run = ctx.run;
  if (ctx.approvalPending || run?.status === "waiting_approval")
    return { kind: "waiting_approval", label: "Waiting for your approval", tone: "orange", detail: "The agent paused before paying. Approve or deny it in the conversation." };
  if (run?.status === "waiting_input" || ctx.purchaseStatus === "needs_limit" || ctx.purchaseStatus === "needs_payment_method")
    return { kind: "waiting_you", label: "Waiting for you", tone: "orange", detail: "The agent needs an answer from you. Open the conversation to reply." };
  if (run?.status === "running") return { kind: "running", label: "Started a run", tone: "blue", detail: "The agent is working on it now. Watch it in the live browser." };
  if (run?.status === "succeeded") return { kind: "done", label: "Done", tone: "green", detail: "The agent started a run for this message and finished it." };
  if (run?.status === "failed")
    return run.stopped
      ? { kind: "stopped", label: "Stopped", tone: "gray", detail: "The run for this message was stopped." }
      : { kind: "failed", label: "Failed", tone: "red", detail: "The run for this message failed. The trace shows where." };
  if (ctx.purchaseStatus === "cancelled") return { kind: "stopped", label: "Stopped", tone: "gray", detail: "You cancelled this purchase." };
  if (ctx.replied) return { kind: "replied", label: "Replied", tone: "green", detail: "The agent answered in the same conversation." };
  return { kind: "received", label: "Received", tone: "gray", detail: "The agent has this message and hasn't answered yet." };
}
