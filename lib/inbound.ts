// Every message from the human, on any channel (web chat, iMessage/SMS via Photon, email via Primitive),
// goes through handleInbound():
//   1. a retried webhook delivery is dropped (event id seen before);
//   2. a sender who isn't in the Avatar's contacts is recorded and ignored, with no reply;
//   3. the message joins its conversation (same web thread, same Photon space, same email thread);
//   4. stop > approval reply > limit for a waiting purchase > note for the running agent > new request.
// Answers are chat events in that conversation; lib/conversations.ts relays them to the channel it came from.
import { read, update, id, now, type Conversation, type Message } from "./store";
import { chores } from "./agent/chores";
import { decide } from "./trust/approvals";
import { parseApprovalReply } from "./adapters/webhooks";
import { startRunInBackground } from "./runner";
import { isStopIntent, postEvent, activeRuns } from "./react-agent/chat";
import { stopAll } from "./react-agent/handle";
import { requestStop } from "./react-agent/chat";
import { startChatRun, type ChatRunDeps } from "./react-agent/start";
import { chatTask, type ChatTask } from "./react-agent/tasks";
import { isTrusted, type Channel } from "./owner";
import { findOrCreateConversation, getConversation } from "./conversations";
import { classify, type Intent, type Planner } from "./router";
import { createPurchase, getPurchase, openPurchase, parseLimit, parseLimitReply, recheckPaymentMethod, setLimit, updatePurchase } from "./purchases";
import { rootDomain } from "./wallet";
import { getChore } from "./agent/chores";
import type { Purchase } from "./store";

export type Inbound = {
  channel: Channel;
  text: string;
  from?: string;
  subject?: string;
  spaceId?: string;
  agentLine?: string;
  /** Webhook event id, to drop retried deliveries. */
  eventId?: string;
  /** Web chat: the thread the message was typed in. Unset = a new thread. */
  conversationId?: string;
};
export type InboundDeps = { planner?: Planner; runDeps?: ChatRunDeps; userId?: string };
export type InboundResult = { ignored?: "duplicate" | "untrusted"; conversationId?: string; reply?: string; runId?: string; purchaseId?: string };

function seen(eventId: string | undefined): boolean {
  if (!eventId) return false;
  return update((db) => {
    if (db.seenEvents.includes(eventId)) return true;
    db.seenEvents.push(eventId);
    if (db.seenEvents.length > 500) db.seenEvents.splice(0, db.seenEvents.length - 500);
    return false;
  });
}

function recordChannelMessage(m: Inbound, conversationId: string | undefined, untrusted: boolean) {
  if (m.channel === "web") return;
  const msg: Message = {
    id: id("msg"),
    channel: m.channel,
    direction: "in",
    text: m.channel === "email" && m.subject ? `${m.subject}\n${m.text}` : m.text,
    from: m.from,
    at: now(),
    ...(conversationId ? { conversationId } : {}),
    ...(untrusted ? { untrusted: true } : {}),
  };
  update((db) => {
    db.messages.push(msg);
    if (db.messages.length > 500) db.messages.splice(0, db.messages.length - 500);
    // Legacy fan-out (CLI runs) texts the last trusted Photon conversation.
    if (!untrusted && m.channel === "photon" && m.spaceId) db.photonSpace = { spaceId: m.spaceId, senderId: m.agentLine };
  });
}

/** The task a purchase runs once its limit is set. */
function purchaseTask(p: Purchase): { taskId: "pay-bill" | "web"; target?: "gym" | "parabank"; task?: ChatTask; choreId?: string } {
  if (p.task.kind === "builtin") return { taskId: "pay-bill", target: p.task.target };
  return { taskId: "web", task: webTask(p.title, p.task.startUrl, p.task.instructions, p), choreId: `web:${p.host}` };
}

export function webTask(title: string, startUrl: string, instructions: string, purchase?: Pick<Purchase, "merchant">): ChatTask {
  const host = new URL(startUrl).hostname.toLowerCase();
  return {
    title,
    startUrl,
    // A purchase may hand off to a hosted checkout (Stripe Checkout is the common one).
    allowedHosts: [rootDomain(host), ...(purchase ? ["checkout.stripe.com"] : [])],
    blockedUrls: [],
    ...(purchase ? { successCheck: "Does the page confirm the order or payment is complete?" } : {}),
    task: [
      instructions,
      `Start at ${startUrl} and stay on this site.`,
      "If you need something only the human knows (account details, a choice), use ask_user. Never guess credentials.",
      purchase
        ? `This is a purchase from ${purchase.merchant}. Before the final Pay / Place order / Buy click, call request_approval with the exact total and payee on the page. Only click after it's approved.`
        : "Don't buy, pay or submit anything that costs money: this task isn't a purchase.",
      "Finish with an honest summary (what you did, order or confirmation number, total).",
    ].join("\n"),
  };
}

/** Start the run for a purchase that has its limit. */
function startPurchase(p: Purchase, deps: InboundDeps): { runId?: string; reason?: string } {
  const t = purchaseTask(p);
  const started = startChatRun(t.taskId, deps.runDeps, t.target, deps.userId ?? "me", {
    conversationId: p.conversationId,
    purchaseId: p.id,
    task: t.task,
    choreId: t.choreId,
  });
  return started.run ? { runId: started.run.id } : { reason: started.reason };
}

function limitPrompt(p: Purchase) {
  const pm = read().wallet.paymentMethods.find((x) => x.id === p.paymentMethodId);
  const amount = p.expectedUsd !== undefined ? ` The bill says $${p.expectedUsd.toFixed(2)}.` : "";
  return `${p.title}: I'll pay with ${pm?.label ?? "your Wallet"}.${amount} What's the most I may spend on this purchase?`;
}

export async function handleInbound(m: Inbound, deps: InboundDeps = {}): Promise<InboundResult> {
  if (seen(m.eventId)) return { ignored: "duplicate" };
  const text = m.text.trim().slice(0, 2000);
  if (!isTrusted(m.channel, m.from, deps.userId)) {
    recordChannelMessage(m, undefined, true);
    console.warn(`[inbound] ignored a message from an unknown ${m.channel} sender`);
    return { ignored: "untrusted" };
  }
  const conv: Conversation = findOrCreateConversation({ ...m, text });
  recordChannelMessage(m, conv.id, false);

  const convRun = activeRuns().find((r) => r.conversationId === conv.id);
  postEvent({ conversationId: conv.id, ...(convRun ? { runId: convRun.id } : {}), role: "user", kind: "text", text });
  const say = (reply: string, extra: Partial<InboundResult> & { purchaseId?: string; asPrompt?: boolean } = {}): InboundResult => {
    postEvent({
      conversationId: conv.id,
      ...(convRun ? { runId: convRun.id } : {}),
      role: "agent",
      kind: extra.asPrompt ? "text" : "status",
      text: reply,
      ...(extra.purchaseId ? { purchaseId: extra.purchaseId } : {}),
    });
    return { conversationId: conv.id, reply, ...(extra.runId ? { runId: extra.runId } : {}), ...(extra.purchaseId ? { purchaseId: extra.purchaseId } : {}) };
  };

  // 1. Stop wins over everything, on every channel.
  if (isStopIntent(text)) {
    const open = openPurchase(conv.id);
    if (open) updatePurchase(open.id, { status: "cancelled" });
    // This chat's task if it has one; said anywhere else, stop means stop everything.
    const mine = activeRuns().filter((r) => r.conversationId === conv.id);
    const n = mine.length ? (await Promise.all(mine.map((r) => requestStop(r.id, m.channel)))).filter(Boolean).length : await stopAll(m.channel);
    return say(n ? `Stopped${n > 1 ? ` ${n} tasks` : ""}. Pending approvals are denied and the browser is closed.` : open ? "Cancelled. I won't buy it." : "Nothing is running.");
  }

  // 2. "yes abc123" / "no abc123" over text or email. In the web chat, the Approve button on the card decides.
  const yes = parseApprovalReply(text);
  const pending = read().approvals.filter((a) => a.status === "pending");
  if (yes && pending.length) {
    if (m.channel === "web") return say(yes.approve ? "To approve, tap Approve on the payment card. It shows the exact payee and amount." : "To deny, tap Deny on the payment card, or say stop.");
    // Caller ID can be faked, so a phone call never approves a payment. Saying "stop" still works.
    if (m.channel === "voice")
      return say(yes.approve ? "I don't take payment approvals over the phone. Tap Approve in the app, or reply yes to the text I sent you." : "Okay. To deny it, say stop, or tap Deny in the app.");
    const target = yes.id ? pending.find((a) => a.id.endsWith(yes.id!)) : pending.length === 1 ? pending[0] : undefined;
    if (!target) return say(`Which one? Reply "yes <code>" with one of: ${pending.map((a) => a.id.slice(-6)).join(", ")}.`);
    const a = decide(target.id, yes.approve, m.channel);
    return say(a?.status === "approved" ? `Approved. Paying $${a.amountUsd.toFixed(2)} to ${a.payee}.` : "Denied. I won't pay.");
  }

  if (/^status\b/i.test(text)) {
    const r = [...read().runs].reverse().find((x) => x.conversationId === conv.id) ?? read().runs.at(-1);
    return say(r ? `Last run: ${r.status.replace("_", " ")}. ${r.summary ?? r.error ?? ""}`.trim() : "No runs yet.");
  }

  // 3. A purchase in this conversation is waiting on the human.
  const open = openPurchase(conv.id);
  if (open?.status === "needs_payment_method" && /\b(done|added|try again|retry|ok|ready)\b/i.test(text)) {
    const r = recheckPaymentMethod(open.id, open.task.kind === "builtin");
    if (r.reason) return say(r.reason, { purchaseId: open.id, asPrompt: true });
    return say(limitPrompt(r.purchase), { purchaseId: open.id, asPrompt: true });
  }
  if (open?.status === "needs_limit") {
    const limit = parseLimitReply(text);
    if (limit !== undefined) return applyLimit(open.id, limit, deps, say);
  }

  // 4. A task is going in this conversation: the text is a note for the agent. Tasks in other
  //    conversations don't block this one (several run at once; startChatRun enforces the cap).
  if (convRun) return say("Got it, passing that to the agent.");

  // 5. A new request.
  const intent: Intent = await classify(text, deps.planner);
  if (intent.kind === "help") return say(intent.reply ?? "How can I help?");
  if (intent.kind === "builtin" && intent.id === "connect") {
    const started = startChatRun("connect", deps.runDeps, intent.target, deps.userId ?? "me", { conversationId: conv.id });
    return started.run ? { conversationId: conv.id, reply: "On it.", runId: started.run.id } : say(started.reason ?? "Couldn't start.");
  }
  if (intent.kind === "builtin") {
    const t = chatTask("pay-bill", intent.target);
    const chore = getChore("pay-electric-bill");
    return newPurchase(conv.id, text, deps, say, {
      title: t.title,
      merchant: chore.payment!.payee,
      host: new URL(t.startUrl).hostname.toLowerCase(),
      expectedUsd: chore.payment!.amountUsd,
      invoiceId: chore.payment!.invoiceId,
      needsBankAccount: true,
      task: { kind: "builtin", id: "pay-bill", target: intent.target },
    });
  }
  if (intent.purchase) {
    return newPurchase(conv.id, text, deps, say, {
      title: intent.title,
      merchant: intent.purchase.merchant,
      host: new URL(intent.startUrl).hostname.toLowerCase(),
      expectedUsd: intent.purchase.expectedUsd,
      task: { kind: "web", startUrl: intent.startUrl, instructions: intent.instructions },
    });
  }
  const started = startChatRun("web", deps.runDeps, undefined, deps.userId ?? "me", {
    conversationId: conv.id,
    task: webTask(intent.title, intent.startUrl, intent.instructions),
    choreId: `web:${new URL(intent.startUrl).hostname}`,
  });
  return started.run ? { conversationId: conv.id, reply: "On it.", runId: started.run.id } : say(started.reason ?? "Couldn't start.");
}

type Say = (reply: string, extra?: Partial<InboundResult> & { purchaseId?: string; asPrompt?: boolean }) => InboundResult;

function newPurchase(
  conversationId: string,
  text: string,
  deps: InboundDeps,
  say: Say,
  n: Omit<Parameters<typeof createPurchase>[0], "conversationId" | "limitUsd">,
): InboundResult {
  const limit = parseLimit(text);
  const { purchase, reason } = createPurchase({ ...n, conversationId });
  if (purchase.status === "needs_payment_method") return say(`I can't pay yet: ${reason}`, { purchaseId: purchase.id, asPrompt: true });
  if (limit !== undefined) return applyLimit(purchase.id, limit, deps, say);
  return say(limitPrompt(purchase), { purchaseId: purchase.id, asPrompt: true });
}

/** The human set a limit (in the chat, by text, or by email): check it, then start the run. */
export function applyLimit(purchaseId: string, limitUsd: number, deps: InboundDeps, say: Say): InboundResult {
  const r = setLimit(purchaseId, limitUsd);
  if (!r.ok) return say(r.reason, { purchaseId, asPrompt: true });
  const started = startPurchase(r.purchase, deps);
  if (!started.runId) return say(started.reason ?? "Couldn't start.", { purchaseId });
  return say(`Limit set: up to $${limitUsd.toFixed(2)} for ${r.purchase.title}. Starting now.`, { purchaseId, runId: started.runId });
}

/** The web app's limit card: same rules as typing "limit 50". */
export function setPurchaseLimit(purchaseId: string, limitUsd: number, deps: InboundDeps = {}): InboundResult {
  const p = getPurchase(purchaseId);
  if (!p) return { reply: "That purchase is gone." };
  const say: Say = (reply, extra = {}) => {
    postEvent({ conversationId: p.conversationId, role: "agent", kind: extra.asPrompt ? "text" : "status", text: reply, ...(extra.purchaseId ? { purchaseId: extra.purchaseId } : {}) });
    return { conversationId: p.conversationId, reply, ...(extra.runId ? { runId: extra.runId } : {}) };
  };
  postEvent({ conversationId: p.conversationId, role: "user", kind: "text", text: `Limit: $${limitUsd.toFixed(2)}` });
  return applyLimit(purchaseId, limitUsd, deps, say);
}

/** The web app's "Try again" after adding a payment method to the Wallet. */
export function retryPaymentMethod(purchaseId: string): InboundResult {
  const p = getPurchase(purchaseId);
  if (!p || p.status !== "needs_payment_method") return { reply: "Nothing to retry." };
  const r = recheckPaymentMethod(purchaseId, p.task.kind === "builtin");
  const text = r.reason ? r.reason : limitPrompt(r.purchase);
  postEvent({ conversationId: p.conversationId, role: "agent", kind: "text", text, purchaseId });
  return { conversationId: p.conversationId, reply: text, purchaseId };
}

// --- Classic one-shot runner (kept for the CLI and the old tests) ------------------------------------

export async function handleInboundText(text: string, by: string): Promise<string> {
  // "stop", "cancel", "STOP the bill payment", "don't pay": halt whatever is running. Never start a run.
  if (isStopIntent(text)) {
    const n = await stopAll(by);
    return n ? "Stopped. Pending approvals are denied and the browser is closed." : "Nothing is running.";
  }
  const reply = parseApprovalReply(text);
  if (reply) {
    const pending = read().approvals.filter((a) => a.status === "pending");
    const target = reply.id ? pending.find((a) => a.id.endsWith(reply.id!)) : pending.length === 1 ? pending[0] : undefined;
    if (!target) return pending.length ? `Which one? ${pending.map((a) => a.id.slice(-6)).join(", ")}` : "Nothing is waiting for approval.";
    const a = decide(target.id, reply.approve, by);
    return a?.status === "approved" ? `Approved. Paying $${a.amountUsd.toFixed(2)} to ${a.payee}.` : "Denied. I won't pay.";
  }
  if (/^status\b/i.test(text.trim())) {
    const r = read().runs.at(-1);
    return r ? `Last run: ${r.choreId}, ${r.status}. ${r.summary ?? ""}` : "No runs yet.";
  }
  const words = text.toLowerCase();
  const runnable = chores.filter((c) => !c.template);
  const chore = runnable.find((c) => words.includes(c.id)) ?? (/\b(pay|bill)\b/.test(words) ? runnable[0] : undefined);
  if (!chore) return `I can do: ${runnable.map((c) => c.title).join("; ")}. Say "status" any time.`;
  await startRunInBackground(chore.id);
  return `On it: ${chore.title}.`;
}
