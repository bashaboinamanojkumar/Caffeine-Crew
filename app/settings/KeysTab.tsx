"use client";
// Approvals tab (Photon, Primitive) and Keys tab (model, Notte, secret proxy, traceroot).
// These are the server's own keys (.env / smol credentials). The drawer shows set / mock / missing and what is
// in place, never a value, and says how to change them: a shared app link shouldn't be able to swap the team's keys.
import { useCallback, useEffect, useState } from "react";
import s from "./settings.module.css";
import { ICONS } from "./icons";

type KeyInfo = { id: string; tab: "approvals" | "keys"; name: string; use: string; status: "set" | "mock" | "missing" | "off"; checks: { label: string; ok: boolean }[]; fix?: string; detail?: string };
const LABEL = { set: "connected", mock: "mock mode", missing: "missing", off: "off" } as const;

function useKeys() {
  const [keys, setKeys] = useState<KeyInfo[]>();
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setError("");
    try {
      const r = await fetch("/api/vault?keys=1");
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return setError(j.error ?? "Couldn't load the key status.");
      setKeys(j.channels);
    } catch {
      setError("Couldn't reach the server.");
    }
  }, []);
  useEffect(() => void load(), [load]);
  return { keys, error, load };
}

function KeyList({ tab, intro }: { tab: KeyInfo["tab"]; intro: string }) {
  const { keys, error, load } = useKeys();
  if (error) return <div className={s.errorBox} role="alert"><strong>Couldn&apos;t load the key status.</strong><span>{error}</span><button className="ghost" onClick={() => void load()}>Try again</button></div>;
  if (!keys) return <p className={s.loading}>Checking keys…</p>;
  return <>
    <p className={s.intro}>{intro}</p>
    {keys.filter((k) => k.tab === tab).map((k) => (
      <section key={k.id} className={s.group} aria-label={k.name}>
        <div className={s.groupHead}>
          <span className={`${s.icon} ${s[`k_${k.id.replace(/-/g, "_")}`] ?? ""}`}>{ICONS[k.id as keyof typeof ICONS] ?? ICONS.keys}</span>
          <div><h3>{k.name}</h3><p>{k.use}</p></div>
          <span className={`${s.pill} ${s[`pill_${k.status}`]}`}>{LABEL[k.status]}</span>
        </div>
        {k.detail && <code className={s.detail}>{k.detail}</code>}
        <ul className={s.checks}>
          {k.checks.map((c) => <li key={c.label} className={c.ok ? s.ok : s.no}>{c.ok ? ICONS.check : ICONS.cross}{c.label}</li>)}
        </ul>
        {k.fix && <p className={k.status === "missing" ? s.fixBad : s.fix}>{k.fix}</p>}
      </section>
    ))}
    <p className={s.footnote}>Server keys live in .env (local) or the smol credentials (deploy) and are never sent to this page. They&apos;re read-only here, so a shared app link can&apos;t swap the team&apos;s keys.</p>
  </>;
}

export function ApprovalsTab() {
  return <KeyList tab="approvals" intro="How the agent reaches you: approval requests and updates by text, receipts and codes by email." />;
}

export function KeysTab() {
  return <KeyList tab="keys" intro="What the agent runs on: the model, the Notte browser and vault, the optional secret proxy, and tracing." />;
}
