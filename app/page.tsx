"use client";
// The personal agent, as sketched: Avatar + Wallet (yours) on the left, the chat, the agent's channels
// (email, phone, SMS, browser) with every conversation, and the live browser on the right.
// Talk to it here, by text or by email: it answers where you asked.
import { useCallback, useEffect, useRef, useState } from "react";
import { Viewer } from "./Viewer";
import { SettingsButton } from "./Settings";
import { Roi } from "./Roi";
import { GenUI } from "./chat/GenUI";
import type { ChatEvent } from "@/lib/store";
import s from "./home.module.css";

type Channel = { id: "email" | "sms" | "phone" | "browser"; label: string; address?: string; state: "live" | "mock" | "off"; note?: string };
type ConvItem = {
  id: string;
  channel: "web" | "photon" | "email";
  title: string;
  from?: string;
  updatedAt: string;
  last?: { role: string; text: string };
  runStatus?: string;
  purchaseStatus?: string;
  needsYou: boolean;
};
type PaymentMethod = { id: string; kind: "card" | "bank_account"; label: string; last4?: string; brand?: string; exp?: string; host?: string; valid: boolean };
type Wallet = { hasVault: boolean; logins: { url: string; host: string; username: string }[]; paymentMethods: PaymentMethod[] };
type Inbox = {
  conversations: ConvItem[];
  channels: Channel[];
  owner: { name: string; contacts: { emails: string[]; phones: string[]; senders: string[] } };
  wallet: Wallet;
  limits: { maxPerPaymentUsd: number; maxDailyUsd: number; spentTodayUsd: number };
  unknownSenders: { channel: "photon" | "email" | "console"; from: string; text: string; at: string }[];
  aspectRatio: string;
  banks: { label: string; site: string }[];
  activeRunId?: string;
  activeConversationId?: string;
  feeds: Feeds;
};
type FeedMessage = { id: string; direction: "in" | "out"; from?: string; text: string; at: string; conversationId?: string; untrusted: boolean; mocked: boolean };
type FeedRun = { id: string; title: string; status: string; steps: number; at: string; summary: string; conversationId?: string; viewerUrl?: string };
type Feeds = { email: FeedMessage[]; sms: FeedMessage[]; phone: { id: string; from?: string; at: string; text: string; conversationId?: string }[]; browser: FeedRun[] };
type Approval = { id: string; payee: string; amountUsd: number; reason: string; status: string; decidedBy?: string; limitUsd?: number };
type PurchaseView = { id: string; title: string; merchant: string; status: string; limitUsd?: number; expectedUsd?: number; paymentMethod?: string };
type Thread = {
  conversation: { id: string; channel: "web" | "photon" | "email"; title: string; from?: string };
  events: ChatEvent[];
  run?: { id: string; status: string; stopped?: boolean; viewerUrl?: string; summary?: string; error?: string; steps: number };
  approvals: Approval[];
  purchases: PurchaseView[];
};

const LIVE = new Set(["running", "waiting_approval", "waiting_input"]);
const TAB_OF: Record<ConvItem["channel"], Channel["id"]> = { web: "browser", photon: "sms", email: "email" };
const TAB_NAME: Record<Channel["id"], string> = { email: "Email", sms: "SMS", phone: "Phone", browser: "Browser" };
const when = (iso: string) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : d.toLocaleDateString([], { month: "short", day: "numeric" });
};
const CHANNEL_NAME: Record<ConvItem["channel"], string> = { web: "chat", photon: "SMS / iMessage", email: "email" };
const SUGGESTIONS = ["Pay my electric bill, up to $50", "Buy the cream on checkout.stripe.dev (Stripe test mode), up to $40", "Register me at the bank"];
const money = (n: number) => `$${n.toFixed(2)}`;

async function call(url: string, method: "POST" | "DELETE" = "POST", body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  return { ok: r.ok, data };
}

export default function Home() {
  const [inbox, setInbox] = useState<Inbox>();
  const [thread, setThread] = useState<Thread>();
  const [selected, setSelected] = useState<string | undefined>();
  const [tab, setTab] = useState<Channel["id"]>("email");
  const [drawer, setDrawer] = useState<"avatar" | "wallet" | undefined>();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  // ?c=<conversation> (links in texts and emails) selects that conversation.
  useEffect(() => {
    const c = new URLSearchParams(window.location.search).get("c");
    if (c) setSelected(c);
  }, []);

  const refreshInbox = useCallback(async () => {
    const r = await fetch("/api/inbox", { cache: "no-store" });
    if (!r.ok) return setError(r.status === 401 ? "Log in first: open /?token=<APP_TOKEN> once." : `The server answered ${r.status}.`);
    setInbox(await r.json());
  }, []);
  const refreshThread = useCallback(async () => {
    if (!selected) return setThread(undefined);
    const r = await fetch(`/api/conversations/${selected}`, { cache: "no-store" });
    if (r.ok) setThread(await r.json());
  }, [selected]);

  const live = Boolean(thread?.run && LIVE.has(thread.run.status)) || Boolean(inbox?.activeRunId);
  useEffect(() => {
    void refreshInbox();
    const t = setInterval(refreshInbox, live ? 1500 : 3000);
    return () => clearInterval(t);
  }, [refreshInbox, live]);
  useEffect(() => {
    void refreshThread();
    const t = setInterval(refreshThread, live ? 1000 : 2500);
    return () => clearInterval(t);
  }, [refreshThread, live]);
  const count = thread?.events.length ?? 0;
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [count, selected]);

  async function send(msg: string, to?: string) {
    if (!msg.trim()) return;
    setBusy(true);
    setError("");
    const r = await call("/api/messages", "POST", { text: msg, conversationId: to ?? (thread?.conversation.channel === "web" ? selected : undefined) });
    if (!r.ok) setError(String(r.data.error ?? "Couldn't send."));
    else {
      setText("");
      if (typeof r.data.conversationId === "string") setSelected(r.data.conversationId);
    }
    setBusy(false);
    void refreshInbox();
    void refreshThread();
  }

  async function answer(ev: ChatEvent, action: "submit" | "done" | "cancel", values: Record<string, string>) {
    const r = await call("/api/chat/answer", "POST", { runId: ev.runId, eventId: ev.id, action, values });
    void refreshThread();
    return r.ok ? undefined : String(r.data.error ?? "Couldn't send.");
  }

  async function decide(a: Approval, approve: boolean) {
    const r = await call(`/api/approvals/${a.id}`, "POST", { approve });
    if (!r.ok) setError(String(r.data.error ?? "Couldn't record your decision."));
    void refreshThread();
  }

  if (!inbox) return <main className={s.loading}>{error || "Loading your agent…"}</main>;

  const conv = thread?.conversation;
  const canType = !conv || conv.channel === "web";
  const run = thread?.run;
  const viewer = run && LIVE.has(run.status) ? run.viewerUrl : undefined;
  const feed = inbox.feeds;
  const counts: Record<Channel["id"], number> = { email: feed.email.length, sms: feed.sms.length, phone: feed.phone.length, browser: feed.browser.length };
  const trust = async (channel: string, from: string) => {
    await call("/api/avatar/trust", "POST", { channel, from });
    void refreshInbox();
  };
  const initial = (inbox.owner.name || "me").slice(0, 1).toUpperCase();

  return (
    <main>
      <header>
        <div className="brand"><span className="mark" aria-hidden="true" /> Personal agent</div>
        <div className="row">
          <span className="muted"><a href="/chat">Agent console</a> · <a href="/classic">Classic</a></span>
          <SettingsButton />
        </div>
      </header>

      <div className={s.shell}>
        <nav className={s.rail} aria-label="You">
          <button className={s.railBtn} aria-pressed={drawer === "avatar"} onClick={() => setDrawer(drawer === "avatar" ? undefined : "avatar")}>
            <span className={s.avatarDot}>{initial}</span>Avatar
          </button>
          <button className={s.railBtn} aria-pressed={drawer === "wallet"} onClick={() => setDrawer(drawer === "wallet" ? undefined : "wallet")}>
            <span className={s.walletIcon} aria-hidden="true" />Wallet
          </button>
        </nav>

        <section className={`${s.panel} ${s.chat}`} aria-label="Chat">
          <div className="bar">
            <span className={`title ${s.chatHead}`}>
              <strong className="host">{conv ? conv.title : "New chat"}</strong>
              {conv && <span className={s.badge}>{CHANNEL_NAME[conv.channel]}</span>}
            </span>
            <span className={s.chatTools}>
              {inbox.conversations.length > 0 && (
                <select aria-label="Recent conversations" value={selected ?? ""} onChange={(e) => setSelected(e.target.value || undefined)}>
                  <option value="">Recent…</option>
                  {inbox.conversations.map((c) => (
                    <option key={c.id} value={c.id}>{c.needsYou ? "● " : ""}{c.title} · {CHANNEL_NAME[c.channel]}</option>
                  ))}
                </select>
              )}
              <button type="button" className={s.ghost} onClick={() => setSelected(undefined)}>+ New</button>
            </span>
          </div>
          <div className={s.log} aria-live="polite">
            {!thread && (
              <div className={s.hint}>
                <p>Ask me to pay a bill or buy something on any website. I use your Wallet, ask before I pay, and never go over the limit you set.</p>
                <p className={s.caption}>You can also text or email me: I answer where you asked.</p>
              </div>
            )}
            {thread?.events.map((ev) => (
              <EventView key={ev.id} ev={ev} thread={thread} onAnswer={answer} onDecide={decide} onWallet={() => setDrawer("wallet")} refresh={refreshThread} />
            ))}
            <div ref={endRef} />
          </div>
          <form className={s.composer} onSubmit={(e) => { e.preventDefault(); if (canType) void send(text); }}>
            {canType ? (
              <>
                <div className={s.chips}>
                  {live ? (
                    <button type="button" className={s.stop} disabled={busy} onClick={() => send("Stop", inbox.activeConversationId && getChannel(inbox, inbox.activeConversationId) === "web" ? inbox.activeConversationId : undefined)}>Stop</button>
                  ) : (
                    SUGGESTIONS.map((x) => <button key={x} type="button" className={s.chip} disabled={busy} onClick={() => send(x)}>{x}</button>)
                  )}
                </div>
                <div className={s.row}>
                  <input value={text} onChange={(e) => setText(e.target.value)} placeholder={live ? "Tell the agent something, or say stop" : "What should I do?"} aria-label="Message" disabled={busy} />
                  <button type="submit" disabled={busy || !text.trim()}>Send</button>
                </div>
              </>
            ) : (
              <p className={s.note}>
                This conversation is on {CHANNEL_NAME[conv!.channel]}{conv!.from ? ` with ${conv!.from}` : ""}: I reply there. You can still approve and answer cards here.{" "}
                <button type="button" className="link" onClick={() => setSelected(undefined)}>New chat here</button>
              </p>
            )}
            {error && <p role="alert">{error}</p>}
          </form>
        </section>

        <section className={`${s.panel} ${s.inbox}`} aria-label="What the agent received">
          <div className={s.channels} role="tablist" aria-label="Agent channels">
            {inbox.channels.map((c) => (
              <button key={c.id} role="tab" id={`tab-${c.id}`} aria-controls="feed" className={s.channel} aria-selected={tab === c.id}
                title={[c.address, c.note].filter(Boolean).join(" · ") || c.state} onClick={() => setTab(c.id)}>
                <span><span className={`${s.dot} ${s[c.state]}`} />{TAB_NAME[c.id]}{counts[c.id] > 0 && <span className={s.count}>{counts[c.id]}</span>}</span>
                <small>{c.state === "live" ? (c.address ? c.address.replace(/^(.{14}).+$/, "$1…") : "live") : c.state === "mock" ? "mock" : "not set up"}</small>
              </button>
            ))}
          </div>
          <div className={s.feedHead}>
            <span>{channelLine(inbox.channels.find((c) => c.id === tab)!)}</span>
          </div>
          <div className={s.list} id="feed" role="tabpanel" aria-labelledby={`tab-${tab}`}>
            {(tab === "email" || tab === "sms") && (
              feed[tab].length === 0 ? (
                <p className={s.hint}>{tab === "email" ? "No emails yet. Email the agent's address and they show up here." : "No texts yet. Text the agent's number and they show up here."}</p>
              ) : feed[tab].map((m) => (
                <div key={m.id} className={`${s.item} ${m.untrusted ? s.ignored : ""} ${m.direction === "out" ? s.out : ""}`} aria-current={Boolean(m.conversationId) && m.conversationId === selected}
                  role={m.conversationId ? "button" : undefined} tabIndex={m.conversationId ? 0 : undefined}
                  onClick={() => m.conversationId && setSelected(m.conversationId)}
                  onKeyDown={(e) => { if (e.key === "Enter" && m.conversationId) setSelected(m.conversationId); }}>
                  <span className={s.itemTop}>
                    <strong>{m.direction === "in" ? `From ${m.from ?? "unknown"}` : `Agent replied${m.from ? ` to ${m.from}` : ""}`}</strong>
                    <span className={s.caption}>{when(m.at)}</span>
                  </span>
                  <p>{m.text}</p>
                  {(m.untrusted || m.mocked) && (
                    <div className={s.itemActions}>
                      {m.untrusted && <span className={`${s.badge} ${s.needs}`}>ignored: not in your contacts</span>}
                      {m.mocked && <span className={s.badge}>mock, not sent</span>}
                      {m.untrusted && m.from && <button className={s.ghost} onClick={(e) => { e.stopPropagation(); void trust(tab === "sms" ? "photon" : "email", m.from!); }}>Trust sender</button>}
                    </div>
                  )}
                </div>
              ))
            )}
            {tab === "phone" && (
              feed.phone.length === 0 ? <p className={s.hint}>No calls yet. Phone calls need a voice provider, and none is set up in .env yet.</p>
              : feed.phone.map((c) => (
                <button key={c.id} className={s.item} onClick={() => c.conversationId && setSelected(c.conversationId)}>
                  <span className={s.itemTop}><strong>Call from {c.from ?? "unknown"}</strong><span className={s.caption}>{when(c.at)}</span></span>
                  <p>{c.text}</p>
                </button>
              ))
            )}
            {tab === "browser" && (
              feed.browser.length === 0 ? <p className={s.hint}>No browser runs yet. Every task the agent does on a website shows up here.</p>
              : feed.browser.map((r) => (
                <button key={r.id} className={s.item} aria-current={Boolean(r.conversationId) && r.conversationId === selected} onClick={() => r.conversationId && setSelected(r.conversationId)}>
                  <span className={s.itemTop}>
                    <strong>{r.title}</strong>
                    <span className={`${s.badge} ${LIVE.has(r.status) ? s.needs : ""}`}>{r.status.replace("_", " ")}</span>
                  </span>
                  <span className={s.itemText}>{when(r.at)} · {r.steps} steps{r.summary ? ` · ${r.summary}` : ""}</span>
                </button>
              ))
            )}
          </div>
        </section>

        <section className={`${s.panel} browser ${s.browser}`} aria-label="Live browser">
          <div className="bar">
            <span className="title"><span className="host">{run ? `browser · ${run.status.replace("_", " ")} · ${run.steps} steps` : "browser"}</span></span>
            {viewer && <a href={viewer} target="_blank" rel="noreferrer">Open full screen ↗</a>}
          </div>
          {viewer ? <Viewer src={viewer} ratio={inbox.aspectRatio} /> : (
            <div className="stage" style={{ aspectRatio: inbox.aspectRatio }}>
              <div className="welcome">
                <h1>{run ? (LIVE.has(run.status) ? "Starting browser…" : run.status === "succeeded" ? "Done" : "Browser closed") : "Live browser"}</h1>
                <p>{run?.summary ?? run?.error ?? "When the agent works on a website, you watch it here and can take over at any time."}</p>
              </div>
            </div>
          )}
          <div className={s.browserFoot}>
            Limits: {money(inbox.limits.maxPerPaymentUsd)} per payment · {money(inbox.limits.maxDailyUsd)} per day · spent today {money(inbox.limits.spentTodayUsd)}
          </div>
        </section>
      </div>

      {/* What it saves you: measured on the practice gyms (lib/roi/measured.json, ./gyms.sh roi). */}
      <div className="workspace roi-wrap"><Roi /></div>

      {drawer && <div className={s.scrim} onClick={() => setDrawer(undefined)} />}
      {drawer === "avatar" && <AvatarDrawer inbox={inbox} onClose={() => setDrawer(undefined)} refresh={refreshInbox} />}
      {drawer === "wallet" && <WalletDrawer inbox={inbox} onClose={() => setDrawer(undefined)} refresh={refreshInbox} />}
    </main>
  );
}

const getChannel = (inbox: Inbox, cid: string) => inbox.conversations.find((c) => c.id === cid)?.channel;

function channelLine(c: Channel) {
  if (c.state === "off") return c.note ?? "Not set up.";
  const where = c.address ? `${c.address} · ` : "";
  return c.state === "mock" ? `${where}mock: replies show here, nothing is sent` : `${where}live${c.note ? ` · ${c.note}` : ""}`;
}

function EventView({ ev, thread, onAnswer, onDecide, onWallet, refresh }: {
  ev: ChatEvent;
  thread: Thread;
  onAnswer: (ev: ChatEvent, action: "submit" | "done" | "cancel", values: Record<string, string>) => Promise<string | undefined>;
  onDecide: (a: Approval, approve: boolean) => void;
  onWallet: () => void;
  refresh: () => void;
}) {
  if ((ev.kind === "ask" || ev.kind === "handoff") && ev.ui)
    return (
      <div className={`${s.msg} ${s.agent}`}>
        <GenUI surface={ev.ui} answered={ev.answer} liveUrl={ev.runId === thread.run?.id ? thread.run?.viewerUrl : undefined} onAction={(a, v) => onAnswer(ev, a, v)} />
      </div>
    );
  if (ev.kind === "approval") {
    const a = thread.approvals.find((x) => x.id === ev.approvalId);
    if (!a) return null;
    return (
      <div className={`${s.msg} ${s.agent}`}>
        <div className={`${s.card} ${s.approval}`}>
          <h3>Payment approval</h3>
          <div className={s.amount}>{money(a.amountUsd)}</div>
          <div>to <strong>{a.payee}</strong></div>
          {a.limitUsd !== undefined && <p className={s.caption}>Your limit for this purchase: {money(a.limitUsd)}</p>}
          <p>{a.reason}</p>
          {a.status === "pending" ? (
            <div className={s.actions}>
              <button className={s.ghost} onClick={() => onDecide(a, false)}>Deny</button>
              <button onClick={() => onDecide(a, true)}>Approve {money(a.amountUsd)}</button>
            </div>
          ) : <p className={s.caption}>{a.status}{a.decidedBy ? ` · ${a.decidedBy}` : ""}</p>}
        </div>
      </div>
    );
  }
  const p = ev.purchaseId ? thread.purchases.find((x) => x.id === ev.purchaseId) : undefined;
  if (p && ev.kind === "text" && ev.role === "agent") return <PurchaseCard p={p} text={ev.text} onWallet={onWallet} refresh={refresh} />;
  return (
    <div className={`${s.msg} ${ev.role === "user" ? s.user : ev.role === "system" ? s.system : s.agent}`}>
      <span>{ev.text}</span>
    </div>
  );
}

/** A purchase waiting on you: a payment method from the Wallet, then this purchase's limit. */
function PurchaseCard({ p, text, onWallet, refresh }: { p: PurchaseView; text: string; onWallet: () => void; refresh: () => void }) {
  const [limit, setLimit] = useState(p.expectedUsd ? String(Math.ceil(p.expectedUsd / 5) * 5) : "");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  async function go(url: string, body?: unknown) {
    setBusy(true);
    setErr("");
    const r = await call(url, "POST", body);
    setBusy(false);
    if (!r.ok) setErr(String(r.data.error ?? "Couldn't send."));
    refresh();
  }
  return (
    <div className={`${s.msg} ${s.agent}`}>
      <div className={`${s.card} ${s.purchase}`}>
        <h3>{p.title}</h3>
        <p>{text}</p>
        {p.status === "needs_payment_method" && (
          <div className={s.actions}>
            <button className={s.ghost} onClick={onWallet}>Open Wallet</button>
            <button disabled={busy} onClick={() => go(`/api/purchases/${p.id}/retry`)}>I added one, try again</button>
          </div>
        )}
        {p.status === "needs_limit" && (
          <form className={s.money} onSubmit={(e) => { e.preventDefault(); void go(`/api/purchases/${p.id}/limit`, { limitUsd: limit }); }}>
            <span>Limit $</span>
            <input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} aria-label="Limit for this purchase in dollars" />
            <button disabled={busy || !limit}>Set limit</button>
          </form>
        )}
        {p.status !== "needs_limit" && p.status !== "needs_payment_method" && (
          <p className={s.caption}>
            {p.status}{p.limitUsd !== undefined ? ` · limit ${money(p.limitUsd)}` : ""}{p.paymentMethod ? ` · ${p.paymentMethod}` : ""}
          </p>
        )}
        {err && <p className={s.err}>{err}</p>}
      </div>
    </div>
  );
}

function Drawer({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <aside className={s.drawer} aria-label={title}>
      <div className="bar"><span className="title">{title}</span><button className="link" onClick={onClose}>Close</button></div>
      {children}
    </aside>
  );
}

function useForm<T extends Record<string, string>>(init: T) {
  const [v, setV] = useState(init);
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>();
  const [busy, setBusy] = useState(false);
  const bind = (k: keyof T) => ({ value: v[k], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV((x) => ({ ...x, [k]: e.target.value })) });
  async function submit(url: string, body: unknown, done: string, reset = true) {
    setBusy(true);
    setMsg(undefined);
    const r = await call(url, "POST", body);
    setBusy(false);
    if (r.ok) {
      setMsg({ ok: true, text: done });
      if (reset) setV(init);
    } else setMsg({ ok: false, text: String(r.data.error ?? "Couldn't save.") });
    return r.ok;
  }
  return { v, bind, msg, busy, submit };
}

function AvatarDrawer({ inbox, onClose, refresh }: { inbox: Inbox; onClose: () => void; refresh: () => void }) {
  const o = inbox.owner;
  const f = useForm({ name: o.name, emails: o.contacts.emails.join(", "), phones: o.contacts.phones.join(", "), senders: o.contacts.senders.join(", ") });
  return (
    <Drawer title="Avatar" onClose={onClose}>
      <section>
        <h2>You</h2>
        <p>The agent works for you. It only takes requests and approvals from your own email and phone; anyone else who writes to it is ignored.</p>
        <form onSubmit={async (e) => { e.preventDefault(); if (await f.submit("/api/avatar", { name: f.v.name, emails: f.v.emails, phones: f.v.phones, senders: f.v.senders }, "Saved.", false)) refresh(); }}>
          <label>Name <input {...f.bind("name")} /></label>
          <label>Your email addresses <input {...f.bind("emails")} placeholder="you@example.com, …" /></label>
          <label>Your phone numbers <input {...f.bind("phones")} placeholder="+1 415 555 0100" /></label>
          <label>Other trusted sender ids (iMessage handles) <input {...f.bind("senders")} /></label>
          <button disabled={f.busy}>Save</button>
          {f.msg && <p className={f.msg.ok ? s.ok : s.err}>{f.msg.text}</p>}
        </form>
      </section>
      <section>
        <h2>Your agent can be reached at</h2>
        {inbox.channels.map((c) => (
          <div key={c.id} className={s.entry}>
            <span><span className={`${s.dot} ${s[c.state]}`} />{c.label}{c.address ? `: ${c.address}` : ""}</span>
            <span className={s.caption}>{c.state === "live" ? "live" : c.state === "mock" ? "mock (shown in the app only)" : "not set up"}</span>
          </div>
        ))}
        <p className={s.caption}>Channels are configured in .env (Primitive for email, Photon for SMS / iMessage, Notte for the browser).</p>
      </section>
    </Drawer>
  );
}

function WalletDrawer({ inbox, onClose, refresh }: { inbox: Inbox; onClose: () => void; refresh: () => void }) {
  const w = inbox.wallet;
  const login = useForm({ url: "", username: "", password: "", mfaSecret: "" });
  const card = useForm({ holder: "", number: "", exp: "", cvv: "", label: "" });
  const bank = useForm({ label: "Checking", site: inbox.banks[0]?.site ?? "", last4: "" });
  const remove = async (url: string) => {
    await call(url, "DELETE");
    refresh();
  };
  const cardOnFile = w.paymentMethods.find((p) => p.kind === "card");
  return (
    <Drawer title="Wallet" onClose={onClose}>
      <section>
        <h2>Payment methods</h2>
        <p className={s.secure}>Card numbers, passwords and codes go straight into your Notte vault. This app keeps only the label and last 4 digits.</p>
        {w.paymentMethods.length === 0 && <p>No payment method yet. Purchases wait until you add one.</p>}
        {w.paymentMethods.map((p) => (
          <div key={p.id} className={s.entry}>
            <span>
              <strong>{p.label}</strong> {p.kind === "card" ? `· exp ${p.exp}` : `· ${p.host}`} {!p.valid && <span className={`${s.badge} ${s.needs}`}>expired</span>}
            </span>
            <button className="link" onClick={() => remove(`/api/wallet/methods/${p.id}`)}>Remove</button>
          </div>
        ))}
        <details>
          <summary>{cardOnFile ? "Replace the card" : "Add a card"}</summary>
          <form onSubmit={async (e) => { e.preventDefault(); if (await card.submit("/api/wallet/cards", card.v, "Card saved to your vault.")) refresh(); }}>
            <label>Name on card <input {...card.bind("holder")} autoComplete="off" /></label>
            <label>Card number <input {...card.bind("number")} inputMode="numeric" autoComplete="off" placeholder="4242 4242 4242 4242 (Stripe test card)" /></label>
            <div className={s.two}>
              <label>Expiry <input {...card.bind("exp")} placeholder="MM/YY" autoComplete="off" /></label>
              <label>CVC <input {...card.bind("cvv")} type="password" inputMode="numeric" autoComplete="off" /></label>
            </div>
            <label>Label (optional) <input {...card.bind("label")} placeholder="Test Visa" /></label>
            <button disabled={card.busy}>{card.busy ? "Saving…" : "Save card to vault"}</button>
            {card.msg && <p className={card.msg.ok ? s.ok : s.err}>{card.msg.text}</p>}
            <p className={s.caption}>Your vault holds one card; a new one replaces it.</p>
          </form>
        </details>
        <details>
          <summary>Link a bank account (for bills paid from a bank)</summary>
          <form onSubmit={async (e) => { e.preventDefault(); if (await bank.submit("/api/wallet/accounts", bank.v, "Account linked.")) refresh(); }}>
            <label>Bank
              <select {...bank.bind("site")}>
                {inbox.banks.map((b) => <option key={b.site} value={b.site}>{b.label}</option>)}
              </select>
            </label>
            <div className={s.two}>
              <label>Account name <input {...bank.bind("label")} /></label>
              <label>Last 4 (optional) <input {...bank.bind("last4")} inputMode="numeric" /></label>
            </div>
            <button disabled={bank.busy}>Link account</button>
            {bank.msg && <p className={bank.msg.ok ? s.ok : s.err}>{bank.msg.text}</p>}
          </form>
        </details>
      </section>
      <section>
        <h2>Logins</h2>
        <p>Saved logins work on any website: the agent signs in for you without ever seeing the password.</p>
        {w.logins.map((l) => (
          <div key={l.host} className={s.entry}>
            <span><strong>{l.host}</strong> · {l.username}</span>
            <button className="link" onClick={() => remove(`/api/wallet/logins?host=${encodeURIComponent(l.host)}`)}>Remove</button>
          </div>
        ))}
        <details>
          <summary>Add a login</summary>
          <form onSubmit={async (e) => { e.preventDefault(); if (await login.submit("/api/wallet/logins", login.v, "Login saved to your vault.")) refresh(); }}>
            <label>Website <input {...login.bind("url")} placeholder="https://example.com" autoComplete="off" /></label>
            <label>Email or username <input {...login.bind("username")} autoComplete="off" /></label>
            <label>Password <input {...login.bind("password")} type="password" autoComplete="new-password" /></label>
            <label>2FA secret (optional) <input {...login.bind("mfaSecret")} autoComplete="off" placeholder="Base32 TOTP seed" /></label>
            <button disabled={login.busy}>{login.busy ? "Saving…" : "Save login to vault"}</button>
            {login.msg && <p className={login.msg.ok ? s.ok : s.err}>{login.msg.text}</p>}
          </form>
        </details>
      </section>
      <section>
        <h2>Spending</h2>
        <div className={s.entry}><span>Per payment (cap)</span><strong>{money(inbox.limits.maxPerPaymentUsd)}</strong></div>
        <div className={s.entry}><span>Per day</span><strong>{money(inbox.limits.maxDailyUsd)}</strong></div>
        <div className={s.entry}><span>Spent today</span><strong>{money(inbox.limits.spentTodayUsd)}</strong></div>
        <p className={s.caption}>Every purchase also gets its own limit, which you set when you ask. Each payment still needs your approval.</p>
      </section>
    </Drawer>
  );
}
