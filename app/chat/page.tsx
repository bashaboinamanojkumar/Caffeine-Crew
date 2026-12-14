"use client";
// Chat with the ReAct agent while watching its browser. The agent narrates, asks for what only you know
// (forms rendered from its generative UI), hands you the browser for CAPTCHAs, and asks before it pays.
import { useCallback, useEffect, useRef, useState } from "react";
import { SettingsButton } from "../Settings";
import { sendJson, usePoll } from "../connection";
import { Viewer } from "../Viewer";
import { GenUI } from "./GenUI";
import { StepGroup } from "../StepGroup";
import { foldSteps } from "@/lib/chat-steps";
import type { ChatEvent } from "@/lib/store";
import s from "./chat.module.css";

type Approval = { id: string; payee: string; amountUsd: number; reason: string; status: string; decidedBy?: string };
type ChatState = {
  run?: { id: string; status: string; stopped?: boolean; viewerUrl?: string; summary?: string; error?: string; traceId?: string; steps: number };
  events: ChatEvent[];
  approvals: Approval[];
  limits: { maxPerPaymentUsd: number; maxDailyUsd: number };
  aspectRatio: string;
};

const SUGGESTIONS = ["Pay my electric bill", "Add all my card offers", "Register me at the bank", "Stop"];
const LIVE = new Set(["running", "waiting_approval", "waiting_input"]);

const postJson = (url: string, body: unknown) => sendJson(url, "POST", body);

export default function ChatPage() {
  const [state, setState] = useState<ChatState>();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const server = usePoll();
  const endRef = useRef<HTMLDivElement>(null);

  const { poll } = server;
  const refresh = useCallback(async () => {
    const data = await poll<ChatState>("/api/chat");
    if (data) setState(data);
  }, [poll]);

  const live = Boolean(state?.run && LIVE.has(state.run.status));
  useEffect(() => {
    void refresh();
    const t = setInterval(refresh, live ? 1000 : 4000);
    return () => clearInterval(t);
  }, [refresh, live]);
  const count = state?.events.length ?? 0;
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [count]);

  async function send(msg: string) {
    if (!msg.trim()) return;
    setBusy(true);
    setError("");
    const r = await postJson("/api/chat", { text: msg });
    if (!r.ok) setError(String(r.data.error ?? "Couldn't send."));
    else setText("");
    setBusy(false);
    void refresh();
  }

  async function answer(ev: ChatEvent, action: "submit" | "done" | "cancel", values: Record<string, string>) {
    const r = await postJson("/api/chat/answer", { runId: ev.runId, eventId: ev.id, action, values });
    void refresh();
    return r.ok ? undefined : String(r.data.error ?? "Couldn't send.");
  }

  async function decide(a: Approval, approve: boolean) {
    const r = await postJson(`/api/approvals/${a.id}`, { approve });
    if (!r.ok) setError(String(r.data.error ?? "Couldn't record your decision."));
    void refresh();
  }

  if (!state) return <main className={s.loading}>{error || server.message || "Loading chat…"}</main>;
  const run = state.run;
  const viewer = live ? run?.viewerUrl : undefined;

  return (
    <main>
      <header>
        <div className="brand"><span className="mark" aria-hidden="true" /> Personal agent · chat</div>
        <div className="row"><a className="muted" href="/">Home</a> <a className="muted" href="/classic">Classic view</a><SettingsButton /></div>
      </header>
      <div className={s.layout}>
        <section className={`browser ${s.browser}`} aria-label="Live browser">
          <div className="bar">
            <span className="title"><span className="host">{run ? `${run.status.replace("_", " ")} · ${run.steps} steps` : "No run yet"}</span></span>
            <span className="row">
              {run?.traceId && <a href={`/api/chat/trace?runId=${run.id}`} target="_blank" rel="noreferrer" title={`traceroot trace ${run.traceId}`}>Trace ↗</a>}
              {viewer && <a href={viewer} target="_blank" rel="noreferrer">Open full screen ↗</a>}
            </span>
          </div>
          {viewer ? <Viewer src={viewer} ratio={state.aspectRatio} /> : (
            <div className="stage" style={{ aspectRatio: state.aspectRatio }}>
              <div className="welcome">
                <h1>{live ? "Starting browser…" : "Ask in the chat"}</h1>
                <p>The agent works in a real browser here. It asks you for passwords and codes in the chat, hands you the browser for CAPTCHAs, and never pays without your tap.</p>
              </div>
            </div>
          )}
          <div className={s.limits}>
            Limits: ${state.limits.maxPerPaymentUsd} per payment · ${state.limits.maxDailyUsd} per day
          </div>
        </section>

        <aside className={s.chat} aria-label="Chat with the agent">
          <div className="bar"><span className="title">Chat</span></div>
          <div className={s.log} aria-live="polite">
            {state.events.length === 0 && <p className={s.hint}>Try “Pay my electric bill” or “Add all my card offers”.</p>}
            {foldSteps(state.events).map((it, i, all) => {
              if (it.kind === "steps")
                return <StepGroup key={it.id} events={it.events} live={i === all.length - 1 && it.runId === run?.id && LIVE.has(run?.status ?? "")} />;
              const ev = it.ev;
              if (ev.kind === "ask" || ev.kind === "handoff")
                return (
                  <div key={ev.id} className={`${s.msg} ${s.agent}`}>
                    <GenUI surface={ev.ui!} answered={ev.answer} liveUrl={ev.runId === run?.id ? run?.viewerUrl : undefined}
                      onAction={(action, values) => answer(ev, action, values)} />
                  </div>
                );
              if (ev.kind === "approval") {
                const a = state.approvals.find((x) => x.id === ev.approvalId);
                if (!a) return null;
                return (
                  <div key={ev.id} className={`${s.msg} ${s.agent}`}>
                    <div className={`${s.card} ${s.approval}`}>
                      <h3>Payment approval</h3>
                      <div className={s.amount}>${a.amountUsd.toFixed(2)}</div>
                      <div>to <strong>{a.payee}</strong></div>
                      <p>{a.reason}</p>
                      {a.status === "pending" ? (
                        <div className={s.actions}>
                          <button className={s.ghost} onClick={() => decide(a, false)}>Deny</button>
                          <button onClick={() => decide(a, true)}>Approve ${a.amountUsd.toFixed(2)}</button>
                        </div>
                      ) : <p className={s.caption}>{a.status}{a.decidedBy ? ` · ${a.decidedBy}` : ""}</p>}
                    </div>
                  </div>
                );
              }
              return (
                <div key={ev.id} className={`${s.msg} ${ev.role === "user" ? s.user : ev.role === "system" ? s.system : s.agent}`}>
                  <span>{ev.text}</span>
                </div>
              );
            })}
            <div ref={endRef} />
          </div>
          <form className={s.composer} onSubmit={(e) => { e.preventDefault(); void send(text); }}>
            <div className={s.chips}>
              {SUGGESTIONS.filter((x) => (x === "Stop" ? live : !live)).map((x) => (
                <button key={x} type="button" className={x === "Stop" ? s.stop : s.chip} disabled={busy} onClick={() => send(x)}>{x}</button>
              ))}
            </div>
            <div className={s.row}>
              <input value={text} onChange={(e) => setText(e.target.value)} placeholder={live ? "Tell the agent something, or say stop" : "What should I do?"}
                aria-label="Message" disabled={busy} />
              <button type="submit" disabled={busy || !text.trim()}>Send</button>
            </div>
            {(error || server.message) && <p role="alert">{error || server.message}</p>}
          </form>
        </aside>
      </div>
    </main>
  );
}
