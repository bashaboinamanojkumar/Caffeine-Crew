"use client";
// Logins tab: the user's website logins in their Notte vault (lib/vault.ts via /api/vault), grouped by purpose.
// Write-only: the server never sends back a password or 2FA seed, only that one is set. The agent signs in
// with these (and back in when a session expires) through {{secret:vault.*}} placeholders.
import { useCallback, useEffect, useState } from "react";
import s from "./settings.module.css";
import { ICONS } from "./icons";

type Purpose = "bank" | "bills" | "email" | "subscriptions" | "shopping" | "other";
type Login = { url: string; domain: string; username?: string; email?: string; passwordSet: true; mfaSet: boolean; purpose: Purpose; label?: string; updatedAt?: string };
type VaultState = { configured: boolean; logins: Login[] };
type Draft = { url: string; purpose: Purpose; label: string; user: string; password: string; mfaSecret: string; editing: boolean };

const GROUPS: { id: Purpose; title: string; hint: string; example: string; empty: string }[] = [
  { id: "bank", title: "Banks", hint: "Where bills get paid from.", example: "https://parabank.parasoft.com", empty: "No bank login yet. The agent asks you to sign in in the chat, and can save the session to your browser profile." },
  { id: "bills", title: "Bills & utilities", hint: "Power, water, phone and rent portals.", example: "https://bayrent.example", empty: "No bill portals yet." },
  { id: "email", title: "Email", hint: "Inboxes the agent may read receipts and codes from.", example: "https://mail.example.com", empty: "No email logins yet. Codes sent by email reach the agent through Primitive (Approvals tab)." },
  { id: "subscriptions", title: "Subscriptions", hint: "Gyms, streaming, anything you may cancel.", example: "https://gym.example.com", empty: "No subscriptions yet." },
  { id: "shopping", title: "Shopping & disputes", hint: "Stores and card issuers, for refunds and disputes.", example: "https://shop.example.com", empty: "No stores yet." },
  { id: "other", title: "Other", hint: "Anything else.", example: "https://example.com", empty: "Nothing here." },
];

const empty = (purpose: Purpose): Draft => ({ url: "", purpose, label: "", user: "", password: "", mfaSecret: "", editing: false });
const fullUrl = (u: string) => (u.includes("://") ? u : `https://${u}`);
const when = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");

export function LoginsTab() {
  const [state, setState] = useState<VaultState>();
  const [loadError, setLoadError] = useState("");
  const [draft, setDraft] = useState<Draft>();
  const [formError, setFormError] = useState("");
  const [confirming, setConfirming] = useState<string>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const r = await fetch("/api/vault");
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return setLoadError(j.error ?? "Couldn't load your logins.");
      setState(j);
    } catch {
      setLoadError("Couldn't reach the server.");
    }
  }, []);
  useEffect(() => void load(), [load]);

  function edit(d?: Draft) {
    setDraft(d);
    setFormError("");
    setConfirming(undefined);
  }

  async function save() {
    if (!draft) return;
    setBusy(true);
    setFormError("");
    const isEmail = draft.user.includes("@");
    try {
      const r = await fetch("/api/vault", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: draft.url, purpose: draft.purpose, label: draft.label, ...(isEmail ? { email: draft.user } : { username: draft.user }), password: draft.password, mfaSecret: draft.mfaSecret }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return setFormError(j.error ?? "Couldn't save.");
      setDraft(undefined); // the password leaves the page's memory with the form
      await load();
    } catch {
      setFormError("Couldn't reach the server. Nothing was saved.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(l: Login) {
    setBusy(true);
    try {
      const r = await fetch(`/api/vault?url=${encodeURIComponent(fullUrl(l.url))}`, { method: "DELETE" });
      if (!r.ok) return setLoadError((await r.json().catch(() => ({}))).error ?? "Couldn't delete.");
      setConfirming(undefined);
      await load();
    } finally {
      setBusy(false);
    }
  }

  const form = draft && (
    <form className={s.form} onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <h4>{draft.editing ? `Replace the login for ${draft.label || new URL(draft.url).hostname}` : `New ${GROUPS.find((g) => g.id === draft.purpose)?.title.toLowerCase()} login`}</h4>
      <label><span>Website</span><input required value={draft.url} disabled={draft.editing} placeholder={GROUPS.find((g) => g.id === draft.purpose)?.example} onChange={(e) => setDraft({ ...draft, url: e.target.value })} /></label>
      <label><span>Name <i>(optional)</i></span><input value={draft.label} placeholder="e.g. Checking at ParaBank" onChange={(e) => setDraft({ ...draft, label: e.target.value })} /></label>
      <label><span>Username or email</span><input value={draft.user} autoComplete="off" placeholder={draft.editing ? "unchanged" : ""} required={!draft.editing} onChange={(e) => setDraft({ ...draft, user: e.target.value })} /></label>
      <label><span>Password</span><input type="password" value={draft.password} autoComplete="new-password" required={!draft.editing}
        placeholder={draft.editing ? "•••••••• unchanged" : ""} onChange={(e) => setDraft({ ...draft, password: e.target.value })} /></label>
      <label><span>2FA setup key <i>(optional, the base32 key from the QR code)</i></span><input value={draft.mfaSecret} autoComplete="off" placeholder={draft.editing ? "unchanged; type - to remove" : "JBSWY3DPEHPK3PXP"} onChange={(e) => setDraft({ ...draft, mfaSecret: e.target.value })} /></label>
      <p className={s.fine}>Sent once to your Notte vault, then cleared from this page. Nobody can read it back here, the agent included: it types a placeholder that becomes the value inside the browser. If this site goes through the secret proxy, save the proxy&apos;s stand-in instead of the real password.</p>
      {formError && <p role="alert" className={s.formError}>{formError}</p>}
      <div className={s.actions}>
        <button type="button" className="ghost" onClick={() => edit(undefined)}>Cancel</button>
        <button disabled={busy}>{busy ? "Saving…" : draft.editing ? "Replace" : "Save login"}</button>
      </div>
    </form>
  );

  if (!state)
    return loadError ? (
      <div className={s.errorBox} role="alert"><strong>Couldn&apos;t load your logins.</strong><span>{loadError}</span><button className="ghost" onClick={() => void load()}>Try again</button></div>
    ) : <p className={s.loading}>Loading your vault…</p>;

  const mfa = state.logins.filter((l) => l.mfaSet).length;
  return <>
    {state.configured ? (
      <div className={s.summary}>
        <span className={`${s.icon} ${s.vault}`}>{ICONS.logins}</span>
        <div>
          <strong>{state.logins.length ? `${state.logins.length} login${state.logins.length === 1 ? "" : "s"} in your Notte vault` : "Your Notte vault is empty"}</strong>
          <span>{state.logins.length ? `${mfa} with 2FA. ` : ""}The agent signs in with these, and back in when a session expires, without asking you.</span>
        </div>
      </div>
    ) : (
      <div className={s.warnBox}><strong>The vault isn&apos;t connected.</strong><span>Set NOTTE_API_KEY on the server to keep logins in a Notte vault. Until then the agent asks you to sign in in the chat.</span></div>
    )}
    {loadError && <div className={s.errorBox} role="alert"><span>{loadError}</span><button className="ghost" onClick={() => void load()}>Reload</button></div>}
    {GROUPS.map((g) => {
      const logins = state.logins.filter((l) => l.purpose === g.id);
      return (
        <section key={g.id} className={s.group} aria-label={g.title}>
          <div className={s.groupHead}>
            <span className={`${s.icon} ${s[g.id]}`}>{ICONS[g.id]}</span>
            <div><h3>{g.title} {logins.length > 0 && <small>{logins.length}</small>}</h3><p>{g.hint}</p></div>
            <button className={s.add} disabled={!state.configured || busy} onClick={() => edit(empty(g.id))} aria-label={`Add a ${g.title} login`}>+ Add</button>
          </div>
          {logins.length === 0 && draft?.purpose !== g.id && <p className={s.empty}>{g.empty}</p>}
          {logins.map((l) => (
            <div key={l.url} className={s.item}>
              <span className={s.avatar} aria-hidden="true">{(l.label ?? l.domain).slice(0, 1).toUpperCase()}</span>
              <div className={s.itemText}>
                <strong>{l.label ?? l.domain}</strong>
                <span>{l.username ?? l.email} · {l.domain}</span>
                <span className={s.badges}>
                  <em className={s.ok}>password set</em>
                  <em className={l.mfaSet ? s.ok : s.no}>{l.mfaSet ? "2FA on" : "no 2FA"}</em>
                  {l.updatedAt && <em className={s.plain}>updated {when(l.updatedAt)}</em>}
                </span>
              </div>
              {confirming === l.url ? (
                <div className={s.itemActions}>
                  <button className={s.danger} disabled={busy} onClick={() => void remove(l)}>{busy ? "Deleting…" : "Delete"}</button>
                  <button className="link" disabled={busy} onClick={() => setConfirming(undefined)}>Keep</button>
                </div>
              ) : (
                <div className={s.itemActions}>
                  <button className="link" disabled={busy} onClick={() => edit({ ...empty(l.purpose), url: fullUrl(l.url), label: l.label ?? "", editing: true })}>Replace</button>
                  <button className="link" disabled={busy} onClick={() => { edit(undefined); setConfirming(l.url); }}>Delete</button>
                </div>
              )}
            </div>
          ))}
          {draft?.purpose === g.id && form}
        </section>
      );
    })}
  </>;
}
