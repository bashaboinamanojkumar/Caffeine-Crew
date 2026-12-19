"use client";
// The personal agent, as sketched: Avatar + Wallet (yours) on the left, the chat, the agent's channels
// (email, phone, SMS, browser) with every conversation, and the live browser on the right.
// Talk to it here, by text or by email: it answers where you asked.
// Look: Liquid Glass (design/mockup/index.html). Rail, chat and inbox share one glass window; the browser is its own.
import { useCallback, useEffect, useRef, useState } from "react";
import { Viewer } from "./Viewer";
import { SettingsButton } from "./Settings";
import { Roi } from "./Roi";
import { GenUI } from "./chat/GenUI";
import { StepGroup } from "./StepGroup";
import { foldSteps } from "@/lib/chat-steps";
import { I } from "./home-icons";
import { getJson, sendJson, usePoll } from "./connection";
import type { ChatEvent } from "@/lib/store";
import s from "./home.module.css";

type Channel = { id: "email" | "sms" | "phone" | "browser"; label: string; address?: string; state: "live" | "mock" | "off"; note?: string };
type ConvItem = {
  id: string;
  channel: "web" | "photon" | "email" | "voice";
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
  /** custom: the owner set them in the Wallet; otherwise they are the .env defaults. */
  limits: { maxPerPaymentUsd: number; maxDailyUsd: number; spentTodayUsd: number; custom: boolean };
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
  conversation: { id: string; channel: "web" | "photon" | "email" | "voice"; title: string; from?: string };
  events: ChatEvent[];
  run?: { id: string; status: string; stopped?: boolean; viewerUrl?: string; summary?: string; error?: string; steps: number };
  approvals: Approval[];
  purchases: PurchaseView[];
};

const LIVE = new Set(["running", "waiting_approval", "waiting_input"]);
const TAB_NAME: Record<Channel["id"], string> = { email: "Email", sms: "SMS", phone: "Phone", browser: "Browser" };
const TAB_ICON: Record<Channel["id"], React.ReactNode> = { email: I.mail, sms: I.sms, phone: I.phone, browser: I.globe };
const when = (iso: string) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : d.toLocaleDateString([], { month: "short", day: "numeric" });
};
const CHANNEL_NAME: Record<ConvItem["channel"], string> = { web: "chat", photon: "SMS / iMessage", email: "email", voice: "phone call" };
const CHANNEL_ICON: Record<ConvItem["channel"], React.ReactNode> = { web: I.chat, photon: I.sms, email: I.mail, voice: I.phone };
// Only demos that can finish: checkout.stripe.dev's Pay button does nothing when the agent drives it.
const SUGGESTIONS = ["Pay my electric bill, up to $50", "Register me at the bank"];
const money = (n: number) => `$${n.toFixed(2)}`;
const pct = (part: number, whole: number) => `${Math.max(0, Math.min(100, whole > 0 ? (part / whole) * 100 : 0))}%`;
const words = (status: string) => status.replace(/_/g, " ");
/** How you reach the agent on a channel: tap to email, text or call it. */
const REACH: Partial<Record<Channel["id"], { verb: string; title: string; href: (address: string) => string }>> = {
  email: { verb: "Email", title: "Email me", href: (a) => `mailto:${a}` },
  sms: { verb: "Text", title: "Text or iMessage me", href: (a) => `sms:${a.replace(/[^\d+]/g, "")}` },
  phone: { verb: "Call", title: "Call me", href: (a) => `tel:${a.replace(/[^\d+]/g, "")}` },
};
// An address wraps after "@" and before a ".", never mid-word ("primitive.e / mail").
const Addr = ({ value }: { value: string }) => <>{value.split(/(?<=@)|(?=\.)/).map((part, i) => <span key={i}>{i > 0 && <wbr />}{part}</span>)}</>;
const reach = (c: Channel) => (c.state !== "off" && c.address && REACH[c.id] ? { verb: REACH[c.id]!.verb, href: REACH[c.id]!.href(c.address) } : undefined);
/** Status colour: orange waits on you, blue is working, green is done, red failed. */
function tone(status: string) {
  if (status.startsWith("waiting") || status.startsWith("needs")) return s.orange;
  if (status === "running") return s.blue;
  if (status === "succeeded" || status === "paid" || status === "done") return s.green;
  if (status === "failed") return s.red;
  return s.gray;
}

const call = sendJson;

export default function Home() {
  const [inbox, setInbox] = useState<Inbox>();
  const [thread, setThread] = useState<Thread>();
  const [selected, setSelected] = useState<string | undefined>();
  const [tab, setTab] = useState<Channel["id"]>("email");
  const [drawer, setDrawer] = useState<"avatar" | "wallet" | "limits" | undefined>();
  // On a phone one view shows at a time (tab bar at the bottom); on wider screens all three sit side by side.
  const [view, setView] = useState<"chat" | "inbox" | "browser">("chat");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const server = usePoll();
  const logRef = useRef<HTMLDivElement>(null);

  // ?c=<conversation> (links in texts and emails) selects that conversation.
  useEffect(() => {
    const c = new URLSearchParams(window.location.search).get("c");
    if (c) setSelected(c);
  }, []);

  const { poll } = server;
  const refreshInbox = useCallback(async () => {
    const data = await poll<Inbox>("/api/inbox");
    if (data) setInbox(data);
  }, [poll]);
  const refreshThread = useCallback(async () => {
    if (!selected) return setThread(undefined);
    const data = await getJson<Thread>(`/api/conversations/${selected}`);
    if (data.data) setThread(data.data);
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
  // Scroll the chat log itself, not the page: on a phone the page must stay put under the composer.
  useEffect(() => {
    const log = logRef.current;
    log?.scrollTo({ top: log.scrollHeight, behavior: "smooth" });
  }, [count, selected, view]);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [view]);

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

  if (!inbox) return <main className={s.loading}>{error || server.message || "Loading your agent…"}</main>;

  const conv = thread?.conversation;
  const canType = !conv || conv.channel === "web";
  const run = thread?.run;
  // Stop shows only while the run of the conversation on screen is in progress, as in /chat.
  const running = Boolean(run && LIVE.has(run.status));
  const viewer = running ? run!.viewerUrl : undefined;
  const feed = inbox.feeds;
  const counts: Record<Channel["id"], number> = { email: feed.email.length, sms: feed.sms.length, phone: feed.phone.length, browser: feed.browser.length };
  const trust = async (channel: string, from: string) => {
    await call("/api/avatar/trust", "POST", { channel, from });
    void refreshInbox();
  };
  const initial = (inbox.owner.name || "me").slice(0, 1).toUpperCase();
  const lim = inbox.limits;
  const current = inbox.channels.find((c) => c.id === tab)!;
  const open = (id?: string) => {
    if (!id) return;
    setSelected(id);
    setView("chat");
  };
  const needsYou = inbox.conversations.filter((c) => c.needsYou).length;
  const browsing = running || Boolean(inbox.activeRunId);

  return (
    <main className={s.page} data-view={view}>
      <header>
        <div className="brand"><span className="mark" aria-hidden="true" /> Personal agent</div>
        <div className="row">
          <span className="muted"><a href="/chat">Agent console</a> · <a href="/classic">Classic</a></span>
          <SettingsButton />
        </div>
      </header>

      <div className={s.shell}>
        <div className={s.app}>
          <nav className={`glass ${s.rail}`} aria-label="You">
            <div className={s.railItem}>
              <button className={`${s.railBtn} ${s.avatarBtn}`} aria-pressed={drawer === "avatar"} aria-label="Avatar" onClick={() => setDrawer(drawer === "avatar" ? undefined : "avatar")}>{initial}</button>
              Avatar
            </div>
            <div className={s.railItem}>
              <button className={`${s.railBtn} ${s.walletBtn}`} aria-pressed={drawer === "wallet"} aria-label="Wallet" onClick={() => setDrawer(drawer === "wallet" ? undefined : "wallet")}>{I.wallet}</button>
              Wallet
            </div>
            <span className={s.railSep} />
            <span className={s.railFoot}>{I.lock}Only yours</span>
          </nav>

          <section className={`${s.pane} ${s.chat}`} aria-label="Chat">
            <div className={s.paneHead}>
              <div className={s.headText}>
                <strong title={conv?.title}>{conv ? conv.title : "New chat"}</strong>
                <small>{conv ? <span className={`${s.pill} ${s.blue}`}>{CHANNEL_ICON[conv.channel]}{CHANNEL_NAME[conv.channel]}</span> : "Web chat"}</small>
              </div>
              <span className={s.chatTools}>
                {viewer && <button type="button" className={s.watch} onClick={() => setView("browser")}><i />Watch</button>}
                {/* A switcher, not a label: it always reads "Recent…" (the title is on the left), so it never shows a cut-off title. */}
                {inbox.conversations.length > 0 && (
                  <select aria-label="Recent conversations" value="" onChange={(e) => e.target.value && setSelected(e.target.value)}>
                    <option value="">Recent…</option>
                    {inbox.conversations.map((c) => (
                      <option key={c.id} value={c.id}>{c.needsYou ? "● " : ""}{c.title} · {CHANNEL_NAME[c.channel]}</option>
                    ))}
                  </select>
                )}
                <button type="button" className={s.newBtn} onClick={() => setSelected(undefined)}>{I.plus}New</button>
              </span>
            </div>
            <div className={s.log} ref={logRef} aria-live="polite">
              {!thread && (
                <div className={s.hint}>
                  <span className={s.orbBig}>{I.spark}</span>
                  <p>Ask me to pay a bill or buy something on a website. I pay with your Wallet, ask for your approval before every payment, and stay within the limits you set.</p>
                  <p className={s.caption}>You can also email, text or call me, and I’ll reply on the same channel.</p>
                  <ReachList channels={inbox.channels} />
                </div>
              )}
              {thread && foldSteps(thread.events).map((it, i, all) =>
                it.kind === "steps" ? (
                  <StepGroup key={it.id} events={it.events} live={i === all.length - 1 && it.runId === thread.run?.id && LIVE.has(thread.run?.status ?? "")} />
                ) : (
                  <EventView key={it.ev.id} ev={it.ev} thread={thread} onAnswer={answer} onDecide={decide} onWallet={() => setDrawer("wallet")} refresh={refreshThread} />
                ),
              )}
            </div>
            <form className={s.composer} onSubmit={(e) => { e.preventDefault(); if (canType) void send(text); }}>
              {canType ? (
                <>
                  <div className={s.chips}>
                    {running ? (
                      <button type="button" className={s.stop} disabled={busy} onClick={() => send("Stop")}>Stop</button>
                    ) : (
                      SUGGESTIONS.map((x) => <button key={x} type="button" className={s.chip} disabled={busy} onClick={() => send(x)}>{x}</button>)
                    )}
                  </div>
                  <div className={s.inputBar}>
                    <input value={text} onChange={(e) => setText(e.target.value)} placeholder={running ? "Tell the agent something, or say stop" : "What can I take off your plate?"} aria-label="Message" disabled={busy} />
                    <button type="submit" className={s.send} aria-label="Send" disabled={busy || !text.trim()}>{I.arrowUp}</button>
                  </div>
                </>
              ) : (
                <p className={s.note}>
                  {CHANNEL_ICON[conv!.channel]}
                  <span>
                    This conversation is over {CHANNEL_NAME[conv!.channel]}{conv!.from ? <> with <strong>{conv!.from}</strong></> : ""}, so my replies go there. You can still approve payments and answer questions here.{" "}
                    <button type="button" className="link" onClick={() => setSelected(undefined)}>New chat here</button>
                  </span>
                </p>
              )}
              {(error || server.message) && <p role="alert">{error || server.message}</p>}
            </form>
          </section>

          <section className={s.side} aria-label="What the agent received">
            <div className={`glass ${s.channels}`}>
              <div className={s.sectionLabel}><span>Your agent’s channels</span><span>Replies go out on the channel you used</span></div>
              <div className={s.channelGrid} role="tablist" aria-label="Agent channels">
                {inbox.channels.map((c) => (
                  <button key={c.id} role="tab" id={`tab-${c.id}`} aria-controls="feed" className={`${s.channel} ${c.state === "off" ? s.channelOff : ""}`} aria-selected={tab === c.id}
                    title={[c.address, c.note].filter(Boolean).join(" · ") || c.state} onClick={() => setTab(c.id)}>
                    <span className={s.chTop}>
                      <span className={`${s.tile} ${s[`t_${c.id}`]} ${c.state === "off" ? s.t_off : ""}`}>{TAB_ICON[c.id]}</span>
                      {counts[c.id] > 0 ? <span className={s.count}>{counts[c.id]}</span> : <span className={`${s.dot} ${s[c.state]}`} />}
                    </span>
                    <b>{TAB_NAME[c.id]}</b>
                    <small>{c.address && c.state !== "off" ? <><Addr value={c.address} />{c.state === "mock" ? " · mock" : ""}</> : c.state === "live" ? "live" : c.state === "mock" ? "mock" : "not set up"}</small>
                  </button>
                ))}
              </div>
            </div>
            <div className={`${s.pane} ${s.feed}`}>
              <div className={s.feedHead}>
                <div className={s.feedTitle}>
                  <h2>{TAB_NAME[tab]}</h2>
                  {reach(current) && <a className={s.action} href={reach(current)!.href}>{TAB_ICON[tab]}{reach(current)!.verb} the agent</a>}
                </div>
                {current.address && current.id !== "browser" && <div className={s.address} title="The agent’s address"><Addr value={current.address} /></div>}
                <small><span className={`${s.dot} ${s[current.state]}`} />{channelLine(current, current.id === "browser")}</small>
              </div>
              <div className={s.list} id="feed" role="tabpanel" aria-labelledby={`tab-${tab}`}>
                {(tab === "email" || tab === "sms") && (
                  feed[tab].length === 0 ? (
                    <p className={s.hint}>{tab === "email" ? "No emails yet. Messages sent to the agent’s address will appear here." : "No texts yet. Texts sent to the agent’s number will appear here."}</p>
                  ) : feed[tab].map((m) => (
                    <div key={m.id} className={`${s.item} ${m.untrusted ? s.ignored : ""} ${m.direction === "out" ? s.out : ""}`} aria-current={Boolean(m.conversationId) && m.conversationId === selected}
                      role={m.conversationId ? "button" : undefined} tabIndex={m.conversationId ? 0 : undefined}
                      onClick={() => open(m.conversationId)}
                      onKeyDown={(e) => { if (e.key === "Enter") open(m.conversationId); }}>
                      <span className={`${s.tile} ${m.direction === "out" ? s.t_agent : m.untrusted ? s.t_off : s[`t_${tab}`]}`}>{m.direction === "out" ? I.spark : TAB_ICON[tab]}</span>
                      <div className={s.itemBody}>
                        <span className={s.itemTop}>
                          <strong>{m.direction === "in" ? `From ${m.from ?? "unknown"}` : `Agent replied${m.from ? ` to ${m.from}` : ""}`}</strong>
                          <time>{when(m.at)}</time>
                        </span>
                        <p>{m.text}</p>
                        {(m.untrusted || m.mocked) && (
                          <div className={s.itemActions}>
                            {m.untrusted && <span className={`${s.pill} ${s.orange}`}>ignored: not in your contacts</span>}
                            {m.mocked && <span className={`${s.pill} ${s.gray}`}>mock, not sent</span>}
                            {m.untrusted && m.from && <button className={s.small} onClick={(e) => { e.stopPropagation(); void trust(tab === "sms" ? "photon" : "email", m.from!); }}>Trust sender</button>}
                          </div>
                        )}
                      </div>
                    </div>
                  ))
                )}
                {tab === "phone" && (
                  feed.phone.length === 0 ? <p className={s.hint}>No calls yet. {inbox.channels.find((c) => c.id === "phone")?.note ?? "Calls to the agent’s number will appear here."}</p>
                  : feed.phone.map((c) => (
                    <button key={c.id} className={s.item} onClick={() => open(c.conversationId)}>
                      <span className={`${s.tile} ${s.t_phone}`}>{I.phone}</span>
                      <span className={s.itemBody}>
                        <span className={s.itemTop}><strong>Call from {c.from ?? "unknown"}</strong><time>{when(c.at)}</time></span>
                        <p>{c.text}</p>
                      </span>
                    </button>
                  ))
                )}
                {tab === "browser" && (
                  feed.browser.length === 0 ? <p className={s.hint}>No browser runs yet. Each website task the agent runs will be listed here.</p>
                  : feed.browser.map((r) => (
                    <button key={r.id} className={s.item} aria-current={Boolean(r.conversationId) && r.conversationId === selected} onClick={() => open(r.conversationId)}>
                      <span className={`${s.tile} ${s.t_browser}`}>{I.globe}</span>
                      <span className={s.itemBody}>
                        <span className={s.itemTop}><strong title={r.title}>{r.title}</strong><time>{when(r.at)}</time></span>
                        <span className={s.itemText} title={r.summary}>{r.steps} steps{r.summary ? ` · ${r.summary}` : ""}</span>
                        <span className={s.itemActions}><span className={`${s.pill} ${tone(r.status)}`}>{words(r.status)}</span></span>
                      </span>
                    </button>
                  ))
                )}
              </div>
            </div>
          </section>
        </div>

        <section className={`browser ${s.browser}`} aria-label="Live browser">
          <div className="bar">
            <span className="title"><span className="host">{run ? `browser · ${words(run.status)} · ${run.steps} steps` : "Agent’s browser"}</span></span>
            <span className={s.barRight}>
              {viewer && <span className={s.livePill}><i />LIVE</span>}
              {viewer && <a className={s.full} href={viewer} target="_blank" rel="noreferrer">{I.expand}Open full screen</a>}
            </span>
          </div>
          {viewer ? <Viewer src={viewer} ratio={inbox.aspectRatio} /> : (
            <div className="stage" style={{ aspectRatio: inbox.aspectRatio }}>
              <div className="welcome">
                <h1>{run ? (LIVE.has(run.status) ? "Starting browser…" : run.status === "succeeded" ? "Done" : "Browser closed") : "Live browser"}</h1>
                <p>{run?.summary ?? run?.error ?? "When the agent is working on a website, you can watch it here and take over whenever you want."}</p>
              </div>
            </div>
          )}
          <div className={s.browserFoot}>
            <div className={s.footRow}>
              <strong>Limits</strong>
              <span className={s.footRight}>{money(lim.spentTodayUsd)} of {money(lim.maxDailyUsd)} today<button type="button" className={s.small} onClick={() => setDrawer("limits")}>Change</button></span>
            </div>
            <div className={`${s.meter} ${s.meterBlue}`}><span style={{ width: pct(lim.spentTodayUsd, lim.maxDailyUsd) }} /></div>
            <div className={s.stats}>
              <div><small>Per payment</small><b>{money(lim.maxPerPaymentUsd)}</b></div>
              <div><small>Per day</small><b>{money(lim.maxDailyUsd)}</b></div>
              <div><small>Spent today</small><b>{money(lim.spentTodayUsd)}</b></div>
            </div>
          </div>
        </section>
      </div>

      {/* What it saves you: measured on the practice gyms (lib/roi/measured.json, ./gyms.sh roi). */}
      <div className={`workspace roi-wrap ${s.roiArea}`}><Roi /></div>

      <nav className={s.tabbar} aria-label="Sections">
        <button type="button" aria-current={view === "chat"} onClick={() => setView("chat")}>
          {I.chat}<span>Chat</span>{needsYou > 0 && <b className={s.badge} aria-label={`${needsYou} need you`}>{needsYou}</b>}
        </button>
        <button type="button" aria-current={view === "inbox"} onClick={() => setView("inbox")}>{I.mail}<span>Inbox</span></button>
        <button type="button" aria-current={view === "browser"} onClick={() => setView("browser")}>
          {I.globe}<span>Browser</span>{browsing && <i className={s.liveDot} aria-label="working" />}
        </button>
        <button type="button" aria-pressed={drawer === "wallet"} onClick={() => setDrawer("wallet")}>{I.walletSm}<span>Wallet</span></button>
        <button type="button" aria-pressed={drawer === "avatar"} onClick={() => setDrawer("avatar")}><span className={s.tabAvatar}>{initial}</span><span>Me</span></button>
      </nav>

      {drawer && <div className={s.scrim} onClick={() => setDrawer(undefined)} />}
      {drawer === "avatar" && <AvatarDrawer inbox={inbox} initial={initial} onClose={() => setDrawer(undefined)} refresh={refreshInbox} />}
      {(drawer === "wallet" || drawer === "limits") && <WalletDrawer inbox={inbox} focusLimits={drawer === "limits"} onClose={() => setDrawer(undefined)} refresh={refreshInbox} />}
    </main>
  );
}


function channelLine(c: Channel, withAddress = true) {
  if (c.state === "off") return c.note ?? "Not set up.";
  const where = withAddress && c.address ? `${c.address} · ` : "";
  return c.state === "mock" ? `${where}mock: replies show here, nothing is sent` : `${where}live${c.note ? ` · ${c.note}` : ""}`;
}

/** Copies the agent's public address (email or number) and says "Copied" for a moment. */
function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      // No Clipboard API or no permission (plain http, embedded views): fall back to a hidden textarea.
      const t = document.createElement("textarea");
      t.value = text;
      t.setAttribute("readonly", "");
      t.style.position = "fixed";
      t.style.opacity = "0";
      document.body.appendChild(t);
      t.select();
      ok = document.execCommand("copy");
      t.remove();
    }
    if (!ok) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button type="button" className={s.small} aria-live="polite" onClick={() => void copy()} aria-label={copied ? "Copied" : label} title={label}>
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/** The agent's own email, number and phone, each one tap away. */
function ReachList({ channels }: { channels: Channel[] }) {
  return (
    <div className={s.reach}>
      {channels.filter((c) => REACH[c.id]).map((c) => {
        const r = reach(c);
        return (
          <div key={c.id} className={s.reachRow}>
            <span className={`${s.tile} ${s[`t_${c.id}`]} ${c.state === "off" ? s.t_off : ""}`}>{TAB_ICON[c.id]}</span>
            <span className={s.entryText}>
              <strong>{REACH[c.id]!.title}</strong>
              <small className={c.address ? s.addr : undefined}>{c.address ? <Addr value={c.address} /> : c.state === "off" ? "Not set up yet" : "No address yet"}{c.state === "mock" ? " · mock" : ""}</small>
            </span>
            {c.address && <CopyButton text={c.address} label={`Copy the agent’s ${c.id === "email" ? "email address" : "phone number"}`} />}
            {r ? <a className={s.action} href={r.href}>{r.verb}</a> : <span className={`${s.pill} ${s.gray}`}>{c.state === "off" ? "not set up" : "no address yet"}</span>}
          </div>
        );
      })}
    </div>
  );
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
    const pending = a.status === "pending";
    return (
      <div className={`${s.msg} ${s.agent}`}>
        <div className={`${s.card} ${s.approval} ${pending ? s.approvalOpen : ""}`}>
          <div className={s.cardHead}>
            <span className={`${s.tile} ${s.t_orange}`}>{I.hand}</span>
            <div><b>{pending ? "Your approval needed" : "Payment approval"}</b><small>{pending ? "I paused before the pay button." : `${a.status}${a.decidedBy ? ` · ${a.decidedBy}` : ""}`}</small></div>
          </div>
          <div className={s.amount}>{money(a.amountUsd)}</div>
          <div className={s.payee}>to <strong>{a.payee}</strong></div>
          {a.limitUsd !== undefined && (
            <div className={s.limitBox}>
              <div className={s.footRow}><span>Your limit for this purchase</span><b>{money(a.limitUsd)}</b></div>
              <div className={s.meter}><span style={{ width: pct(a.amountUsd, a.limitUsd) }} /></div>
            </div>
          )}
          <p className={s.reason}>{a.reason}</p>
          {pending ? (
            <div className={s.actions}>
              <button className={s.ghost} onClick={() => onDecide(a, false)}>Deny</button>
              <button onClick={() => onDecide(a, true)}>Approve {money(a.amountUsd)}</button>
            </div>
          ) : <p className={s.caption}>{a.status}{a.decidedBy ? ` · ${a.decidedBy}` : ""}</p>}
          {pending && <p className={s.apFoot}>{I.shield}I ask before every payment click.</p>}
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
  const waiting = p.status === "needs_limit" || p.status === "needs_payment_method";
  const tile = p.status === "needs_payment_method" ? s.t_red : p.status === "needs_limit" ? s.t_orange : p.status === "failed" ? s.t_red : s.t_green;
  return (
    <div className={`${s.msg} ${s.agent}`}>
      <div className={`${s.card} ${s.purchase}`}>
        <div className={s.cardHead}>
          <span className={`${s.tile} ${tile}`}>{p.status === "needs_payment_method" ? I.walletSm : p.status === "needs_limit" ? I.hand : I.check}</span>
          <div><b>{p.title}</b><small>{p.merchant}</small></div>
          <span className={`${s.pill} ${tone(p.status)}`}>{words(p.status)}</span>
        </div>
        <p>{text}</p>
        {p.status === "needs_payment_method" && (
          <div className={s.actions}>
            <button onClick={onWallet}>Open Wallet</button>
            <button className={s.ghost} disabled={busy} onClick={() => go(`/api/purchases/${p.id}/retry`)}>I added one, try again</button>
          </div>
        )}
        {p.status === "needs_limit" && (
          <form className={s.money} onSubmit={(e) => { e.preventDefault(); void go(`/api/purchases/${p.id}/limit`, { limitUsd: limit }); }}>
            <label className={s.moneyField}><span>$</span><input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} aria-label="Limit for this purchase in dollars" /></label>
            <button disabled={busy || !limit}>Set limit</button>
          </form>
        )}
        {!waiting && (p.paymentMethod || p.limitUsd !== undefined) && (
          <dl className={s.kv}>
            {p.paymentMethod && <div><dt>Pay with</dt><dd>{p.paymentMethod}</dd></div>}
            {p.limitUsd !== undefined && <div><dt>Limit for this purchase</dt><dd>up to {money(p.limitUsd)}</dd></div>}
          </dl>
        )}
        {p.status === "needs_limit" && <p className={s.caption}>This limit is for this purchase only. I still ask before I pay.</p>}
        {err && <p className={s.err}>{err}</p>}
      </div>
    </div>
  );
}

function Drawer({ title, blurb, onClose, children }: { title: string; blurb: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <aside className={s.drawer} aria-label={title}>
      <div className={s.drawerHead}>
        <div><h2>{title}</h2><p>{blurb}</p></div>
        <button className={s.close} aria-label={`Close ${title}`} onClick={onClose}>{I.close}</button>
      </div>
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

function AvatarDrawer({ inbox, initial, onClose, refresh }: { inbox: Inbox; initial: string; onClose: () => void; refresh: () => void }) {
  const o = inbox.owner;
  const f = useForm({ name: o.name, emails: o.contacts.emails.join(", "), phones: o.contacts.phones.join(", "), senders: o.contacts.senders.join(", ") });
  return (
    <Drawer title="Avatar" blurb="Who your agent listens to." onClose={onClose}>
      <section>
        <div className={s.identity}><span className={s.bigAvatar}>{initial}</span><div><b>{o.name || "You"}</b><small>Owner of this personal agent</small></div></div>
        <p>Only the email addresses, phone numbers and iMessage handles listed below can send the agent requests or approve payments. Messages from anyone else are ignored.</p>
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
        <h3>Your agent can be reached at</h3>
        {/* Only the ways to contact the agent. The browser is something it uses, not an address, so it isn't listed. */}
        <div className={s.group}>
          {inbox.channels.filter((c) => REACH[c.id]).map((c) => (
            <div key={c.id} className={s.entry}>
              <span className={`${s.tile} ${s[`t_${c.id}`]} ${c.state === "off" ? s.t_off : ""}`}>{TAB_ICON[c.id]}</span>
              <span className={s.entryText}>
                <strong>{c.id === "sms" ? "SMS / iMessage" : TAB_NAME[c.id]}</strong>
                {c.address && <small className={s.addr}>{reach(c) ? <a href={reach(c)!.href} aria-label={`${reach(c)!.verb} the agent at ${c.address}`}><Addr value={c.address} /></a> : <Addr value={c.address} />}</small>}
              </span>
              {c.address && <CopyButton text={c.address} label={`Copy the agent’s ${c.id === "email" ? "email address" : "phone number"}`} />}
              <span className={`${s.pill} ${c.state === "live" ? s.green : c.state === "mock" ? s.orange : s.gray}`}>{c.state === "live" ? "live" : c.state === "mock" ? "mock" : "not set up"}</span>
            </div>
          ))}
        </div>
        <p className={s.notice}>{I.chat}<span>The agent replies on the channel a message came in on. Channels are configured in .env: Primitive for email, Photon for SMS and iMessage.</span></p>
      </section>
    </Drawer>
  );
}

function WalletDrawer({ inbox, focusLimits, onClose, refresh }: { inbox: Inbox; focusLimits?: boolean; onClose: () => void; refresh: () => void }) {
  const w = inbox.wallet;
  const login = useForm({ url: "", username: "", password: "", mfaSecret: "" });
  const card = useForm({ holder: "", number: "", exp: "", cvv: "", label: "" });
  const bank = useForm({ label: "Checking", site: inbox.banks[0]?.site ?? "", last4: "" });
  const remove = async (url: string) => {
    await call(url, "DELETE");
    refresh();
  };
  const cardOnFile = w.paymentMethods.find((p) => p.kind === "card");
  const lim = inbox.limits;
  const limits = useForm({ per: String(lim.maxPerPaymentUsd), day: String(lim.maxDailyUsd) });
  // "Change" next to Limits on the home page opens the Wallet here, with the form open.
  const limitsRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (focusLimits) limitsRef.current?.scrollIntoView({ block: "center" });
  }, [focusLimits]);
  return (
    <Drawer title="Wallet" blurb="Your payment methods, logins and limits." onClose={onClose}>
      <section>
        <h3>Payment methods</h3>
        {w.paymentMethods.length === 0 && <p className={s.empty}>No payment method yet. Purchases wait until you add one.</p>}
        {w.paymentMethods.map((p) => p.kind === "card" ? (
          <div key={p.id} className={s.cc}>
            <div className={s.ccTop}>
              <span className={s.ccChip} />
              <span className={s.ccTopRight}>
                <span className={`${s.pill} ${s.onCard}`}>{p.valid ? "valid" : "expired"}</span>
                <button className={s.ccRemove} onClick={() => remove(`/api/wallet/methods/${p.id}`)}>Remove</button>
              </span>
            </div>
            <div className={s.ccNum}>•••• •••• •••• {p.last4 ?? "••••"}</div>
            <div className={s.ccBottom}>
              <div><small>{p.label}</small>{p.exp ? `exp ${p.exp}` : ""}</div>
              <span className={s.ccBrand}>{p.brand ?? "CARD"}</span>
            </div>
          </div>
        ) : (
          <div key={p.id} className={s.entry}>
            <span className={`${s.tile} ${s.t_gray}`}>{I.bank}</span>
            <span className={s.entryText}><strong>{p.label}</strong><small>Bank account · {p.host}</small></span>
            {!p.valid && <span className={`${s.pill} ${s.orange}`}>expired</span>}
            <button className={s.remove} onClick={() => remove(`/api/wallet/methods/${p.id}`)}>Remove</button>
          </div>
        ))}
        <details>
          <summary>{I.card}{cardOnFile ? "Replace the card" : "Add a card"}<span className={s.chev}>{I.chevron}</span></summary>
          <form onSubmit={async (e) => { e.preventDefault(); if (await card.submit("/api/wallet/cards", card.v, "Card saved to your vault.")) refresh(); }}>
            <label>Name on card <input {...card.bind("holder")} autoComplete="off" /></label>
            <label>Card number <input {...card.bind("number")} inputMode="numeric" autoComplete="off" placeholder="4242 4242 4242 4242 (Stripe test card)" /></label>
            <div className={s.two}>
              <label>Expiry <input {...card.bind("exp")} placeholder="MM/YY" autoComplete="off" /></label>
              <label>CVC <input {...card.bind("cvv")} type="password" inputMode="numeric" autoComplete="off" /></label>
            </div>
            <label>Label (optional) <input {...card.bind("label")} placeholder="Test Visa" /></label>
            <button disabled={card.busy}>{I.lock}{card.busy ? "Saving…" : "Save card to vault"}</button>
            {card.msg && <p className={card.msg.ok ? s.ok : s.err}>{card.msg.text}</p>}
            <p className={s.caption}>Your vault holds one card; a new one replaces it.</p>
          </form>
        </details>
        <details>
          <summary>{I.bank}Link a bank account (for bills paid from a bank)<span className={s.chev}>{I.chevron}</span></summary>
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
        <h3>Logins</h3>
        <p>Saved logins work on any website: the agent signs in for you without ever seeing the password.</p>
        {w.logins.length > 0 && (
          <div className={s.group}>
            {w.logins.map((l) => (
              <div key={l.host} className={s.entry}>
                <span className={`${s.tile} ${s.t_indigo}`}>{I.key}</span>
                <span className={s.entryText}><strong>{l.host}</strong><small>{l.username}</small></span>
                <span className={s.dots}>••••••••</span>
                <button className={s.remove} onClick={() => remove(`/api/wallet/logins?host=${encodeURIComponent(l.host)}`)}>Remove</button>
              </div>
            ))}
          </div>
        )}
        <details>
          <summary>{I.key}Add a login<span className={s.chev}>{I.chevron}</span></summary>
          <form onSubmit={async (e) => { e.preventDefault(); if (await login.submit("/api/wallet/logins", login.v, "Login saved to your vault.")) refresh(); }}>
            <label>Website <input {...login.bind("url")} placeholder="https://example.com" autoComplete="off" /></label>
            <label>Email or username <input {...login.bind("username")} autoComplete="off" /></label>
            <label>Password <input {...login.bind("password")} type="password" autoComplete="new-password" /></label>
            <label>2FA secret (optional) <input {...login.bind("mfaSecret")} autoComplete="off" placeholder="Base32 TOTP seed" /></label>
            <button disabled={login.busy}>{I.lock}{login.busy ? "Saving…" : "Save login to vault"}</button>
            {login.msg && <p className={login.msg.ok ? s.ok : s.err}>{login.msg.text}</p>}
          </form>
        </details>
      </section>
      <section>
        <h3>Spending</h3>
        <div className={s.stats}>
          <div><small>Per payment</small><b>{money(lim.maxPerPaymentUsd)}</b></div>
          <div><small>Per day</small><b>{money(lim.maxDailyUsd)}</b></div>
          <div><small>Spent today</small><b>{money(lim.spentTodayUsd)}</b></div>
        </div>
        <div className={`${s.meter} ${s.meterBlue}`}><span style={{ width: pct(lim.spentTodayUsd, lim.maxDailyUsd) }} /></div>
        <p className={s.caption}>
          {money(lim.spentTodayUsd)} of {money(lim.maxDailyUsd)} paid today. {lim.custom ? "You set these limits." : "These are the default limits until you change them."} Every
          purchase also gets its own limit, which you set when you ask, and each payment still needs your approval.
        </p>
        <details ref={limitsRef} open={focusLimits}>
          <summary>{I.hand}Change limits<span className={s.chev}>{I.chevron}</span></summary>
          <form onSubmit={async (e) => {
            e.preventDefault();
            if (await limits.submit("/api/wallet/limits", { maxPerPaymentUsd: Number(limits.v.per), maxDailyUsd: Number(limits.v.day) }, "Saved. The next payment is checked against these.", false)) refresh();
          }}>
            <div className={s.two}>
              <label>Per payment <span className={s.moneyInput}><span>$</span><input {...limits.bind("per")} inputMode="decimal" aria-label="Most for one payment, in dollars" /></span></label>
              <label>Per day <span className={s.moneyInput}><span>$</span><input {...limits.bind("day")} inputMode="decimal" aria-label="Most for one day, in dollars" /></span></label>
            </div>
            <button disabled={limits.busy}>{limits.busy ? "Saving…" : "Save limits"}</button>
            {limits.msg && <p className={limits.msg.ok ? s.ok : s.err}>{limits.msg.text}</p>}
          </form>
        </details>
        <p className={s.secure}>{I.shield}<span>Card numbers, passwords and codes go straight into your Notte vault. This app keeps only the label and last 4 digits.</span></p>
      </section>
    </Drawer>
  );
}
