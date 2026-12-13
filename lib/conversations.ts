// Conversations: one thread with the human on one channel. Replies go back where the request came from:
// the web chat, the same iMessage/SMS conversation (Photon space) or the same email thread.
//
// The chat agent writes ChatEvents. For a conversation that started over Photon or email, relayEvent()
// turns the ones the human must see (status, questions, hand-offs, approvals) into a text or an email.
// Secrets never travel this way: an ask for a password says "answer in the app" with a link.
import { read, update, id, now, type ChatEvent, type Conversation } from "./store";
import { config } from "./config";
import { sendPhoton } from "./adapters/photon";
import { sendEmail } from "./adapters/primitive";
import { emailAddress, getOwner, phoneKey, type Channel } from "./owner";

export const getConversation = (cid?: string) => (cid ? read().conversations.find((c) => c.id === cid) : undefined);
export const conversationOfRun = (runId?: string) => getConversation(read().runs.find((r) => r.id === runId)?.conversationId);
export const appLink = (cid: string) => `${config.appUrl.replace(/\/$/, "")}/?c=${cid}`;

const REPLY_PREFIX = /^\s*((re|fwd?|aw)\s*:\s*)+/i;
export const normSubject = (s = "") => s.replace(REPLY_PREFIX, "").trim().toLowerCase();
const titleFrom = (text: string) => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > 48 ? `${t.slice(0, 47)}…` : t || "New chat";
};

export type InboundRef = { channel: Channel; text: string; from?: string; spaceId?: string; agentLine?: string; subject?: string; conversationId?: string };

/** The conversation an inbound message belongs to, created if new. */
export function findOrCreateConversation(m: InboundRef): Conversation {
  return update((db) => {
    let c: Conversation | undefined;
    if (m.conversationId) c = db.conversations.find((x) => x.id === m.conversationId && x.channel === m.channel);
    else if (m.channel === "photon")
      c = db.conversations.find((x) => x.channel === "photon" && ((m.spaceId && x.spaceId === m.spaceId) || (!m.spaceId && x.from === m.from)));
    else if (m.channel === "voice") c = db.conversations.find((x) => x.channel === "voice" && x.spaceId === m.spaceId);
    else if (m.channel === "email" && m.from) {
      const from = emailAddress(m.from);
      c = [...db.conversations].reverse().find((x) => x.channel === "email" && x.from === from && normSubject(x.subject) === normSubject(m.subject));
    }
    if (!c) {
      const subject = m.subject?.replace(REPLY_PREFIX, "").trim();
      c = {
        id: id("conv"),
        channel: m.channel,
        title: titleFrom(m.channel === "email" && subject ? subject : m.text),
        from: m.from && m.channel === "email" ? emailAddress(m.from) : m.from,
        spaceId: m.spaceId,
        agentLine: m.agentLine,
        subject: m.subject,
        createdAt: now(),
        updatedAt: now(),
      };
      db.conversations.push(c);
    } else c.updatedAt = now();
    return c;
  });
}

export function touchConversation(cid: string) {
  update((db) => {
    const c = db.conversations.find((x) => x.id === cid);
    if (c) c.updatedAt = now();
  });
}

/** Send plain text to the human on the conversation's own channel. The web chat needs nothing sent. */
export async function sendToChannel(c: Conversation, text: string): Promise<void> {
  if (c.channel === "photon") {
    if (c.spaceId) await sendPhoton(text, { spaceId: c.spaceId, senderId: c.agentLine, conversationId: c.id });
  } else if (c.channel === "email") {
    if (c.from) await sendEmail(`Re: ${(c.subject || c.title).replace(REPLY_PREFIX, "")}`, text, c.from, c.id);
  } else if (c.channel === "voice") {
    await sendCallFollowUp(c, text);
  }
}

/**
 * After (or alongside) a phone call, written follow-ups go by text to the caller's own iMessage/SMS thread,
 * else to the last Photon thread, else by email to the human.
 */
async function sendCallFollowUp(c: Conversation, text: string): Promise<void> {
  const db = read();
  const k = c.from ? phoneKey(c.from) : "";
  const sms = [...db.conversations].reverse().find((x) => x.channel === "photon" && x.spaceId && k.length >= 7 && x.from && phoneKey(x.from) === k);
  if (sms?.spaceId) return sendPhoton(text, { spaceId: sms.spaceId, senderId: sms.agentLine, conversationId: c.id });
  if (db.photonSpace || config.photon.spaceId) return sendPhoton(text);
  const to = getOwner().contacts.emails[0];
  if (to) await sendEmail("From your phone call with the agent", text, to, c.id);
}

/** A call is live until ElevenLabs says it ended, or until nobody spoke on it for 90 seconds. */
export const callLive = (c: Conversation) => !c.callEndedAt && Date.now() - Date.parse(c.updatedAt) < 90_000;

/** What a chat event looks like as a text or an email. undefined = the human doesn't need it there. */
export function relayText(ev: ChatEvent, c: Conversation): string | undefined {
  if (ev.role === "user") return undefined;
  const link = appLink(c.id);
  const where = c.channel === "email" ? "email" : "text";
  // A purchase waiting on the human: say what to reply.
  if (ev.purchaseId && ev.kind === "text") {
    const p = read().purchases.find((x) => x.id === ev.purchaseId);
    if (p?.status === "needs_limit") return `${ev.text}\nReply with a limit for this purchase, e.g. "limit ${Math.ceil((p.expectedUsd ?? 45) / 10) * 10}".`;
    if (p?.status === "needs_payment_method") return `${ev.text}\nAdd it in your Wallet (${link}), then reply "done".`;
    return ev.text;
  }
  switch (ev.kind) {
    case "status":
      return /watch it live/i.test(ev.text) ? `${ev.text} ${link}` : ev.text;
    case "ask":
      return `${ev.text}. I need something only you can give me. Answer in the app (passwords never go over ${where}): ${link}`;
    case "handoff":
      return `${ev.text}. Please do it in the live browser, then tap "I'm done": ${link}`;
    case "approval": {
      const a = read().approvals.find((x) => x.id === ev.approvalId);
      if (!a || a.status !== "pending") return undefined;
      const short = a.id.slice(-6);
      const cap = a.limitUsd !== undefined ? ` (your limit for this purchase: $${a.limitUsd.toFixed(2)})` : "";
      return `Approve ${a.action}: $${a.amountUsd.toFixed(2)} to ${a.payee}?${cap}\n${a.reason}\nReply "yes ${short}" or "no ${short}".`;
    }
    default:
      return undefined;
  }
}

/** Called for every new chat event: forward what matters to an email or Photon conversation. */
export function relayEvent(ev: ChatEvent): void {
  const c = getConversation(ev.conversationId);
  if (!c || c.channel === "web") return;
  // On a live call the agent speaks new events on the caller's next turn (lib/voice.ts). Approvals also go
  // by text, because they are never taken over the phone.
  if (c.channel === "voice" && callLive(c) && ev.kind !== "approval") return;
  const text = relayText(ev, c);
  if (text) void sendToChannel(c, text).catch((e) => console.error("[relay]", e instanceof Error ? e.message : e));
}
