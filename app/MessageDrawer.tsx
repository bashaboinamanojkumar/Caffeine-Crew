"use client";
// One message the agent received (or sent) on email or SMS, and what it did about it. Opens from a row in
// the Email / SMS tab. The body is someone else's text: it renders as plain text, links are never clickable.
import { useCallback, useEffect, useRef, useState } from "react";
import { getJson, sendJson } from "./connection";
import { I } from "./home-icons";
import s from "./home.module.css";

type Tone = "orange" | "blue" | "green" | "red" | "gray";
export type MessageDetail = {
  message: {
    id: string;
    channel: "email" | "photon";
    direction: "in" | "out";
    from?: string;
    to?: string;
    at: string;
    subject?: string;
    body: string;
    mocked: boolean;
    untrusted: boolean;
  };
  handling: { kind: string; label: string; tone: Tone; detail: string };
  test: boolean;
  canTrust: boolean;
  links: string[];
  conversation?: { id: string; title: string };
  run?: { id: string; status: string; steps: number; summary?: string; viewerUrl?: string; hasTrace: boolean };
};

const CHANNEL = { email: "Email", photon: "SMS / iMessage" } as const;
const fullTime = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function MessageDrawer({ id, onClose, onOpenConversation, onTrusted }: {
  id: string;
  onClose: () => void;
  onOpenConversation: (conversationId: string) => void;
  onTrusted: () => void;
}) {
  const [d, setD] = useState<MessageDetail>();
  const [error, setError] = useState<string>();
  const [trustMsg, setTrustMsg] = useState<{ ok: boolean; text: string }>();
  const [busy, setBusy] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  const load = useCallback(async () => {
    const r = await getJson<MessageDetail>(`/api/inbox/messages/${encodeURIComponent(id)}`);
    if (r.data) {
      setD(r.data);
      setError(undefined);
    } else setError(r.status === 404 ? "This message is gone. The inbox keeps the last 500 messages." : r.status === 401 ? "Log in first: open /?token=<APP_TOKEN> once." : "Couldn't load this message. Retrying…");
  }, [id]);

  // The status can change while it's open (a run finishes, an approval comes in), so keep it fresh.
  useEffect(() => {
    setD(undefined);
    setError(undefined);
    setTrustMsg(undefined);
    void load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [load]);

  // Focus moves into the dialog, Escape closes it, and focus goes back to the row that opened it.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      opener?.focus?.();
    };
  }, [onClose]);

  async function trust() {
    if (!d?.message.from) return;
    setBusy(true);
    const r = await sendJson("/api/avatar/trust", "POST", { channel: d.message.channel, from: d.message.from });
    setBusy(false);
    setTrustMsg(r.ok ? { ok: true, text: "Trusted. Their next message is a request the agent acts on. This one stays ignored." } : { ok: false, text: String(r.data.error ?? "Couldn't trust this sender.") });
    if (r.ok) onTrusted();
    void load();
  }

  const m = d?.message;
  const title = d ? (d.test ? d.handling.label : m!.subject || (m!.channel === "email" ? "(no subject)" : "Text message")) : "Message";
  const blurb = m ? `${m.direction === "in" ? "Received" : "Sent"} by ${CHANNEL[m.channel].toLowerCase()} · ${fullTime(m.at)}` : "Loading…";

  return (
    <aside className={`${s.drawer} ${s.drawerRight}`} role="dialog" aria-modal="true" aria-labelledby="msg-title" aria-describedby="msg-blurb">
      <div className={s.drawerHead}>
        <div><h2 id="msg-title">{title}</h2><p id="msg-blurb">{blurb}</p></div>
        <button ref={closeRef} className={s.close} aria-label="Close message" onClick={onClose}>{I.close}</button>
      </div>

      {!d && !error && <section aria-busy="true"><p className={s.caption}>Loading message…</p></section>}
      {error && (
        <section role="alert">
          <p className={s.err}>{error}</p>
          {!d && <div className={s.actions}><button className={s.ghost} onClick={onClose}>Close</button></div>}
        </section>
      )}

      {d && m && (
        <>
          <section aria-label="What the agent did">
            <div className={s.sectionLabel}><span>What the agent did</span></div>
            <div><span className={`${s.pill} ${s[d.handling.tone]}`}>{d.handling.label}</span></div>
            <p>{d.handling.detail}</p>
            {d.run && (
              <dl className={s.kv}>
                <div><dt>Run</dt><dd>{d.run.status.replace(/_/g, " ")} · {d.run.steps} steps</dd></div>
                {d.run.summary && <div><dt>Result</dt><dd className={s.kvText}>{d.run.summary}</dd></div>}
              </dl>
            )}
            {(d.conversation || d.run?.viewerUrl || d.run?.hasTrace || d.canTrust) && (
              <div className={s.msgActions}>
                {d.conversation && <button onClick={() => onOpenConversation(d.conversation!.id)}>{I.chat}Open conversation</button>}
                {d.run?.viewerUrl && <a className={s.action} href={d.run.viewerUrl} target="_blank" rel="noreferrer">{I.expand}Open live view</a>}
                {d.run?.hasTrace && <a className={s.action} href={`/api/chat/trace?runId=${encodeURIComponent(d.run.id)}`} target="_blank" rel="noreferrer">Trace ↗</a>}
                {d.canTrust && <button className={s.ghost} disabled={busy} onClick={trust}>{I.shield}Trust sender</button>}
              </div>
            )}
            {trustMsg && <p className={trustMsg.ok ? s.caption : s.err} role="status">{trustMsg.text}</p>}
            {d.test && <p className={s.caption}>{I.check} Your webhook works. Test messages never start anything, and their placeholder sender can't be trusted.</p>}
          </section>

          <section aria-label="Message">
            <div className={s.sectionLabel}><span>Message</span><span>{m.untrusted ? "From outside your contacts" : ""}</span></div>
            <dl className={s.kv}>
              <div><dt>From</dt><dd>{m.from ?? "unknown"}</dd></div>
              <div><dt>To</dt><dd>{m.to ?? (m.direction === "in" ? "the agent" : "unknown")}</dd></div>
              <div><dt>Channel</dt><dd>{CHANNEL[m.channel]}{m.mocked ? " · mock, not sent" : ""}</dd></div>
              <div><dt>Time</dt><dd>{fullTime(m.at)}</dd></div>
              {m.channel === "email" && <div><dt>Subject</dt><dd className={s.kvText}>{m.subject || "(no subject)"}</dd></div>}
            </dl>
            {/* Plain text on purpose: React escapes it, and nothing in it becomes a link. */}
            <div className={s.msgBody} tabIndex={0} aria-label="Message text">{m.body.trim() || "(empty message)"}</div>
            {d.links.length > 0 && (
              <p className={s.caption}>
                {d.links.length === 1 ? "It has a link" : `It has ${d.links.length} links`}, shown as plain text. Check the address before you copy one into a browser.
              </p>
            )}
          </section>
        </>
      )}
    </aside>
  );
}
