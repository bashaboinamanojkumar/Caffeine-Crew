"use client";
// Gear icon + settings drawer: the user's logins (in their Notte vault), grouped by purpose, and the
// status of the messaging/model keys. Secrets are write-only: the UI shows that one is set, and lets you
// replace or delete it, but the server never sends a password, 2FA seed or API key back.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import s from "./settings.module.css";
import { MemoryPanel } from "./MemoryPanel";

type Purpose = "bank" | "bills" | "email" | "subscriptions" | "shopping" | "other";
type Login = { url: string; domain: string; username?: string; email?: string; passwordSet: true; mfaSet: boolean; purpose: Purpose; label?: string; updatedAt?: string };
type Channel = { id: string; name: string; purpose: string; status: "set" | "mock" | "missing"; note: string };
type VaultState = { configured: boolean; logins: Login[]; channels: Channel[] };
type Draft = { url: string; purpose: Purpose; label: string; user: string; password: string; mfaSecret: string; editing: boolean };

const Icon = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
const ICONS: Record<Purpose | "channels" | "gear", ReactNode> = {
  bank: <Icon><path d="M3 10h18L12 4zM5 10v8m4.7-8v8m4.6-8v8M19 10v8M3 20h18" /></Icon>,
  bills: <Icon><path d="M13 2 4 14h7l-1 8 9-12h-7z" /></Icon>,
  email: <Icon><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></Icon>,
  subscriptions: <Icon><path d="M17 2l3 3-3 3" /><path d="M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3" /><path d="M20 13v2a4 4 0 0 1-4 4H4" /></Icon>,
  shopping: <Icon><path d="M6 7h12l-1 13H7z" /><path d="M9 7a3 3 0 0 1 6 0" /></Icon>,
  other: <Icon><circle cx="8" cy="15" r="4" /><path d="m11 12 9-9m-3 3 2 2m-4 0 2 2" /></Icon>,
  channels: <Icon><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></Icon>,
  gear: <Icon><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></Icon>,
};
const GROUPS: { id: Purpose; title: string; hint: string; example: string }[] = [
  { id: "bank", title: "Banks", hint: "Where bills get paid from.", example: "https://parabank.parasoft.com" },
  { id: "bills", title: "Bills & utilities", hint: "Power, water, phone, rent portals.", example: "https://bayrent.example" },
  { id: "email", title: "Email", hint: "Inboxes the agent may read receipts and codes from.", example: "https://mail.example.com" },
  { id: "subscriptions", title: "Subscriptions & memberships", hint: "Gyms, streaming, anything you may cancel.", example: "https://gym.example.com" },
  { id: "shopping", title: "Shopping & disputes", hint: "Stores and card issuers for refunds and disputes.", example: "https://shop.example.com" },
  { id: "other", title: "Other", hint: "Anything else.", example: "https://example.com" },
];

const empty = (purpose: Purpose): Draft => ({ url: "", purpose, label: "", user: "", password: "", mfaSecret: "", editing: false });

export function SettingsButton() {
  const [open, setOpen] = useState(false);
  return <>
    <button className={s.gear} aria-label="Settings: logins, keys and memory" title="Logins, keys and memory" onClick={() => setOpen(true)}>{ICONS.gear}</button>
    {open && <SettingsPanel onClose={() => setOpen(false)} />}
  </>;
}

function SettingsPanel({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<VaultState>();
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"logins" | "memory">("logins");

  const load = useCallback(async () => {
    const r = await fetch("/api/vault");
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return setError(j.error ?? "Couldn't load your logins.");
    setState(j);
  }, []);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  async function save() {
    if (!draft) return;
    setBusy(true);
    setError("");
    const isEmail = draft.user.includes("@");
    const r = await fetch("/api/vault", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: draft.url, purpose: draft.purpose, label: draft.label, ...(isEmail ? { email: draft.user } : { username: draft.user }), password: draft.password, mfaSecret: draft.mfaSecret }),
    });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setError(j.error ?? "Couldn't save.");
    setDraft(undefined); // the password leaves the page's memory with the form
    await load();
  }

  async function remove(l: Login) {
    if (!confirm(`Delete the saved login for ${l.label ?? l.domain}? The agent will ask you to sign in next time.`)) return;
    setBusy(true);
    const r = await fetch(`/api/vault?url=${encodeURIComponent(l.url.includes("://") ? l.url : `https://${l.url}`)}`, { method: "DELETE" });
    setBusy(false);
    if (!r.ok) return setError((await r.json().catch(() => ({}))).error ?? "Couldn't delete.");
    await load();
  }

  const form = draft && (
    <form className={s.form} onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label>Website<input required value={draft.url} disabled={draft.editing} placeholder={GROUPS.find((g) => g.id === draft.purpose)?.example} onChange={(e) => setDraft({ ...draft, url: e.target.value })} /></label>
      <label>Name <span>(optional)</span><input value={draft.label} placeholder="e.g. Checking at ParaBank" onChange={(e) => setDraft({ ...draft, label: e.target.value })} /></label>
      <label>Username or email<input value={draft.user} autoComplete="off" placeholder={draft.editing ? "unchanged" : ""} required={!draft.editing} onChange={(e) => setDraft({ ...draft, user: e.target.value })} /></label>
      <label>Password<input type="password" value={draft.password} autoComplete="new-password" required={!draft.editing}
        placeholder={draft.editing ? "•••••••• unchanged" : ""} onChange={(e) => setDraft({ ...draft, password: e.target.value })} /></label>
      <label>2FA setup key <span>(optional, base32)</span><input value={draft.mfaSecret} autoComplete="off" placeholder={draft.editing ? "unchanged; type - to remove" : "JBSWY3DPEHPK3PXP"} onChange={(e) => setDraft({ ...draft, mfaSecret: e.target.value })} /></label>
      <p className={s.fine}>Sent once to your Notte vault, then cleared from this page. Nobody can read it back here, including the agent: it only types a placeholder.</p>
      <div className={s.actions}>
        <button type="button" className="ghost" onClick={() => setDraft(undefined)}>Cancel</button>
        <button disabled={busy}>{busy ? "Saving…" : draft.editing ? "Replace" : "Save login"}</button>
      </div>
    </form>
  );

  return (
    <div className={s.backdrop} onClick={onClose}>
      <div className={s.panel} role="dialog" aria-modal="true" aria-label="Logins and keys" onClick={(e) => e.stopPropagation()}>
        <div className={s.head}>
          <span className={s.headIcon}>{ICONS.gear}</span>
          {tab === "logins"
            ? <div><h2>Logins &amp; keys</h2><p>Kept in your Notte vault. Write-only: replace or delete, never read back.</p></div>
            : <div><h2>Memory</h2><p>What the agent remembers between runs. Edit, pin or forget anything.</p></div>}
          <button className={s.close} aria-label="Close" onClick={onClose}>×</button>
        </div>
        <div className={s.tabs} role="tablist">
          <button role="tab" aria-selected={tab === "logins"} className={tab === "logins" ? s.tabOn : ""} onClick={() => setTab("logins")}>Logins &amp; keys</button>
          <button role="tab" aria-selected={tab === "memory"} className={tab === "memory" ? s.tabOn : ""} onClick={() => setTab("memory")}>Memory</button>
        </div>
        {tab === "memory" ? <MemoryPanel /> : <>
        {error && <p role="alert" className={s.error}>{error}</p>}
        {!state ? <p className={s.fine}>Loading…</p> : <>
          {!state.configured && <p className={s.warn}>Set NOTTE_API_KEY on the server to store logins in a Notte vault.</p>}
          {GROUPS.map((g) => {
            const logins = state.logins.filter((l) => l.purpose === g.id);
            return (
              <section key={g.id} className={s.group}>
                <div className={s.groupHead}>
                  <span className={`${s.icon} ${s[g.id]}`}>{ICONS[g.id]}</span>
                  <div><h3>{g.title} <small>{logins.length || ""}</small></h3><p>{g.hint}</p></div>
                  <button className={s.add} disabled={!state.configured || busy} onClick={() => setDraft(empty(g.id))} aria-label={`Add a ${g.title} login`}>+ Add</button>
                </div>
                {logins.map((l) => (
                  <div key={l.url} className={s.item}>
                    <div>
                      <strong>{l.label ?? l.domain}</strong>
                      <span>{l.username ?? l.email} · {l.domain}</span>
                      <span className={s.badges}><em>password set</em>{l.mfaSet && <em>2FA</em>}</span>
                    </div>
                    <div className={s.itemActions}>
                      <button className="link" disabled={busy} onClick={() => setDraft({ ...empty(l.purpose), url: l.url.includes("://") ? l.url : `https://${l.url}`, label: l.label ?? "", editing: true })}>Replace</button>
                      <button className="link" disabled={busy} onClick={() => remove(l)}>Delete</button>
                    </div>
                  </div>
                ))}
                {draft?.purpose === g.id && form}
              </section>
            );
          })}
          <section className={s.group}>
            <div className={s.groupHead}>
              <span className={`${s.icon} ${s.channels}`}>{ICONS.channels}</span>
              <div><h3>Messaging, approvals &amp; model keys</h3><p>Server keys from the environment (.env or smol credentials). Shown as set or not, never the value.</p></div>
            </div>
            {state.channels.map((c) => (
              <div key={c.id} className={s.item}>
                <div><strong>{c.name}</strong><span>{c.note}</span></div>
                <span className={`${s.status} ${s[c.status]}`}>● {c.status}</span>
              </div>
            ))}
          </section>
        </>}
        </>}
      </div>
    </div>
  );
}
