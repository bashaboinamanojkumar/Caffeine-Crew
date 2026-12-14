// Read models for the web app (app/page.tsx): the inbox (every conversation on every channel), one
// conversation's thread, and the agent's channels. Nothing secret in here.
import { read } from "./store";
import { config } from "./config";
import { getOwner } from "./owner";
import { walletSummary } from "./wallet";
import { spentTodayUsd } from "./trust/approvals";
import { viewerAspectRatio } from "./notte";
import { secretProxyStatus } from "./secret-proxy";
import { gymBase } from "./react-agent/tasks";
import { voiceConfig } from "./voice";
import { canTrust, handling, splitMessage, testWebhookSource, urlsIn, type HandlingContext } from "./message-view";
import type { Message } from "./store";

type DB = ReturnType<typeof read>;

const LIVE = new Set(["running", "waiting_approval", "waiting_input"]);

/** The agent's own identities, from .env. Mocked channels still work: messages show in the app. */
export function channels() {
  return [
    { id: "email", label: "email", address: config.primitive.from || undefined, state: config.primitive.mock ? "mock" : "live" },
    // The agent's Photon line takes texts and calls, so the call number doubles as the SMS number.
    { id: "sms", label: "SMS / iMessage", address: process.env.PHOTON_NUMBER || process.env.PHOTON_VOICE_NUMBER || undefined, state: config.photon.mock ? "mock" : "live" },
    phoneChannel(),
    { id: "browser", label: "browser", address: "Notte cloud browser", state: config.notte.apiKey ? "live" : "off", note: secretProxyStatus().on ? `Secret proxy on for ${secretProxyStatus().hosts.join(", ")}` : undefined },
  ] as const;
}

/** The phone chip: calls to the Photon line are answered by the ElevenLabs agent (lib/voice.ts). */
function phoneChannel() {
  const v = voiceConfig();
  // The server needs only the agent and its secret; the ElevenLabs API key is for scripts/setup-voice.ts.
  const ready = Boolean(v.agentId && v.llmSecret);
  return {
    id: "phone",
    label: "phone",
    address: v.number || undefined,
    state: ready && v.number ? "live" : "off",
    note: !ready
      ? "Calls need ElevenLabs: run scripts/setup-voice.ts (it sets ELEVENLABS_AGENT_ID and VOICE_LLM_SECRET)."
      : v.number
        ? "Answered by the ElevenLabs agent. Only your own numbers (Avatar) are obeyed."
        : "ElevenLabs agent ready. No Photon line takes calls yet.",
  } as const;
}

export function inbox() {
  const db = read();
  const conversations = [...db.conversations]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 50)
    .map((c) => {
      const events = db.chat.filter((e) => e.conversationId === c.id);
      const last = [...events].reverse().find((e) => e.kind === "text" || e.kind === "status");
      const run = [...db.runs].reverse().find((r) => r.conversationId === c.id);
      const purchase = [...db.purchases].reverse().find((p) => p.conversationId === c.id);
      const waiting =
        db.approvals.some((a) => a.status === "pending" && a.runId === run?.id) ||
        events.some((e) => (e.kind === "ask" || e.kind === "handoff") && !e.answer && run && LIVE.has(run.status)) ||
        purchase?.status === "needs_limit" ||
        purchase?.status === "needs_payment_method";
      return {
        id: c.id,
        channel: c.channel,
        title: c.title,
        from: c.from,
        updatedAt: c.updatedAt,
        last: last ? { role: last.role, text: last.text.slice(0, 140) } : undefined,
        runStatus: run?.status,
        purchaseStatus: purchase?.status,
        needsYou: Boolean(waiting),
      };
    });
  const owner = getOwner();
  return {
    conversations,
    channels: channels(),
    owner: { name: owner.name, contacts: owner.contacts },
    wallet: walletSummary(),
    limits: { maxPerPaymentUsd: config.trust.maxPerPaymentUsd, maxDailyUsd: config.trust.maxDailyUsd, spentTodayUsd: spentTodayUsd() },
    /** Recent messages from people who aren't in the Avatar's contacts (ignored). The owner can trust them. */
    unknownSenders: [...new Map(
      db.messages.filter((m) => m.untrusted && m.from).slice(-20).reverse().map((m) => [m.from!, { channel: m.channel, from: m.from!, text: m.text.slice(0, 80), at: m.at }]),
    ).values()].slice(0, 5),
    aspectRatio: viewerAspectRatio(),
    /** Banks the Wallet can link an account at (both hold fake money). */
    banks: [
      { label: "Bay Bank (practice)", site: gymBase() },
      { label: "ParaBank (demo)", site: "https://parabank.parasoft.com" },
    ],
    activeRunId: db.runs.find((r) => LIVE.has(r.status))?.id,
    /** Where "Stop" goes when the chat shows another conversation. */
    activeConversationId: db.runs.find((r) => LIVE.has(r.status))?.conversationId,
    feeds: feeds(),
  };
}

/** What each of the agent's channels received and sent, newest first: the tabs under the channel bar. */
export function feeds() {
  const db = read();
  const title = new Map(db.conversations.map((c) => [c.id, c.title]));
  const msgs = (channel: "email" | "photon") =>
    db.messages
      .filter((m) => m.channel === channel)
      .slice(-60)
      .reverse()
      .map((m) => ({
        id: m.id,
        direction: m.direction,
        from: m.from,
        text: m.text.slice(0, 280),
        at: m.at,
        to: m.to,
        conversationId: m.conversationId,
        untrusted: Boolean(m.untrusted),
        mocked: Boolean(m.mocked),
        status: pill(db, m),
        canTrust: canTrust(m),
      }));
  return {
    email: msgs("email"),
    sms: msgs("photon"),
    /** Phone calls: one entry per call, with what the caller said last. */
    phone: calls(),
    browser: [...db.runs].reverse().slice(0, 30).map((r) => ({
      id: r.id,
      title: (r.conversationId && title.get(r.conversationId)) || r.choreId,
      // A run you stopped ended on purpose: say "stopped", not "failed".
      status: r.stopped ? "stopped" : r.status,
      steps: r.steps.length,
      at: r.startedAt,
      summary: (r.summary ?? r.error ?? "").slice(0, 200),
      conversationId: r.conversationId,
      viewerUrl: LIVE.has(r.status) ? r.viewerUrl : undefined,
    })),
  };
}

function calls(): Array<{ id: string; from?: string; at: string; text: string; conversationId?: string }> {
  const db = read();
  return db.conversations
    .filter((c) => c.channel === "voice")
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 60)
    .map((c) => {
      const said = db.messages.filter((m) => m.channel === "voice" && m.conversationId === c.id);
      const last = said.at(-1);
      return { id: c.id, from: c.from, at: c.updatedAt, text: last ? `“${last.text.slice(0, 200)}”${c.callEndedAt ? "" : " · on the call"}` : "Call started", conversationId: c.id };
    });
}

export function thread(conversationId: string) {
  const db = read();
  const conversation = db.conversations.find((c) => c.id === conversationId);
  if (!conversation) return undefined;
  const events = db.chat.filter((e) => e.conversationId === conversationId).slice(-150);
  const run = [...db.runs].reverse().find((r) => r.conversationId === conversationId);
  const approvalIds = new Set(events.map((e) => e.approvalId).filter(Boolean));
  const purchaseIds = new Set([...events.map((e) => e.purchaseId), run?.purchaseId].filter(Boolean));
  return {
    conversation,
    events,
    run: run && { id: run.id, status: run.status, stopped: run.stopped, viewerUrl: run.viewerUrl, summary: run.summary, error: run.error, steps: run.steps.length, startedAt: run.startedAt, endedAt: run.endedAt },
    approvals: db.approvals.filter((a) => approvalIds.has(a.id)).map(({ id, payee, amountUsd, reason, status, decidedBy, limitUsd }) => ({ id, payee, amountUsd, reason, status, decidedBy, limitUsd })),
    purchases: db.purchases.filter((p) => purchaseIds.has(p.id)).map(({ id, title, merchant, status, limitUsd, expectedUsd, paymentMethodId }) => ({
      id,
      title,
      merchant,
      status,
      limitUsd,
      expectedUsd,
      paymentMethod: db.wallet.paymentMethods.find((m) => m.id === paymentMethodId)?.label,
    })),
    messages: db.messages.filter((m) => m.conversationId === conversationId).slice(-30),
  };
}

// --- One message on the email or SMS channel, and what the agent did about it (app/MessageDrawer.tsx) ---

const pill = (db: DB, m: Message) => {
  const h = handling(m, followUp(db, m).ctx);
  return { kind: h.kind, label: h.label, tone: h.tone };
};

/** The run, purchase and reply that followed a message in its conversation, up to the next message in. */
function followUp(db: DB, m: Message): { ctx: HandlingContext; run?: DB["runs"][number] } {
  if (m.direction !== "in" || !m.conversationId) return { ctx: {} };
  const next = db.messages.find((x) => x.conversationId === m.conversationId && x.direction === "in" && x.at > m.at)?.at ?? "\uffff";
  const after = (at: string) => at >= m.at && at < next;
  const run = db.runs.find((r) => r.conversationId === m.conversationId && after(r.startedAt));
  const purchase = db.purchases.find((p) => p.conversationId === m.conversationId && after(p.createdAt));
  return {
    run,
    ctx: {
      run: run && { status: run.status, stopped: run.stopped },
      approvalPending: Boolean(run && db.approvals.some((a) => a.runId === run.id && a.status === "pending")),
      purchaseStatus: purchase?.status,
      replied: db.messages.some((x) => x.conversationId === m.conversationId && x.direction === "out" && after(x.at)),
    },
  };
}

/** Everything the message drawer shows. The body is the stored text: the page renders it as text, never HTML. */
export function messageDetail(messageId: string) {
  const db = read();
  const m = db.messages.find((x) => x.id === messageId);
  if (!m || (m.channel !== "email" && m.channel !== "photon")) return undefined;
  const { ctx, run } = followUp(db, m);
  const { subject, body } = splitMessage(m);
  const conv = m.conversationId ? db.conversations.find((c) => c.id === m.conversationId) : undefined;
  const agent = channels().find((c) => c.id === (m.channel === "email" ? "email" : "sms"))?.address;
  const test = testWebhookSource(m);
  return {
    message: {
      id: m.id,
      channel: m.channel,
      direction: m.direction,
      from: m.direction === "in" ? m.from : agent,
      to: m.direction === "in" ? agent : (m.to ?? conv?.from),
      at: m.at,
      subject,
      body,
      mocked: Boolean(m.mocked),
      untrusted: Boolean(m.untrusted),
    },
    handling: handling(m, ctx),
    test: Boolean(test),
    canTrust: canTrust(m),
    /** Links in the body. The page shows them as text, never as clickable links. */
    links: urlsIn(body),
    conversation: conv && { id: conv.id, title: conv.title },
    run: run && {
      id: run.id,
      status: run.status,
      steps: run.steps.length,
      summary: (run.summary ?? run.error ?? "").slice(0, 300) || undefined,
      viewerUrl: LIVE.has(run.status) ? run.viewerUrl : undefined,
      hasTrace: Boolean(run.traceId),
    },
  };
}
