"use client";
// Renders the agent's generative UI (lib/react-agent/genui.ts): a closed catalog of components, so the
// agent can ask for input but can't inject markup, links or buttons of its own.
import { useState } from "react";
import type { Surface, Component } from "@/lib/react-agent/genui";
import s from "./chat.module.css";

type Answered = { action: string; values?: Record<string, string> };

export function GenUI({
  surface,
  answered,
  liveUrl,
  onAction,
}: {
  surface: Surface;
  answered?: Answered;
  liveUrl?: string;
  onAction: (action: "submit" | "done" | "cancel", values: Record<string, string>) => Promise<string | undefined>;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (k: string, v: string) => setValues((x) => ({ ...x, [k]: v }));

  async function press(action: "submit" | "done" | "cancel") {
    setBusy(true);
    setError("");
    const err = await onAction(action, action === "submit" ? values : {});
    setBusy(false);
    if (err) setError(err);
    else setValues({}); // drop passwords and codes from memory as soon as they're sent
  }

  const field = (c: Component) => {
    if (c.component === "Text") return <p key={c.id} className={c.variant === "caption" ? s.caption : undefined}>{c.text}</p>;
    if (c.component === "LiveViewButton")
      return liveUrl ? <a key={c.id} className={s.liveLink} href={liveUrl} target="_blank" rel="noreferrer">{c.label} ↗</a> : null;
    if (answered) {
      const v = answered.values?.[c.name];
      return v ? <div key={c.id} className={s.answeredRow}><span>{c.label}</span><strong>{v}</strong></div> : null;
    }
    if (c.component === "ChoicePicker")
      return (
        <fieldset key={c.id} className={s.choice}>
          <legend>{c.label}</legend>
          {c.options.map((o) => (
            <label key={o} className={values[c.name] === o ? s.picked : undefined}>
              <input type="radio" name={`${surface.surfaceId}-${c.name}`} value={o} checked={values[c.name] === o} onChange={() => set(c.name, o)} disabled={busy} />
              {o}
            </label>
          ))}
        </fieldset>
      );
    const secret = c.kind === "secret" || c.kind === "otp";
    return (
      <label key={c.id} className={s.field}>
        <span>{c.label}{secret && <em> · masked, goes only to the site</em>}</span>
        <input
          type={secret ? "password" : c.kind === "email" ? "email" : c.kind === "number" ? "number" : "text"}
          inputMode={c.kind === "otp" ? "numeric" : undefined}
          autoComplete={c.kind === "otp" ? "one-time-code" : c.kind === "secret" ? "current-password" : c.name === "username" ? "username" : "off"}
          aria-label={c.label}
          placeholder={c.placeholder}
          value={values[c.name] ?? ""}
          onChange={(e) => set(c.name, e.target.value)}
          required={c.required}
          disabled={busy}
        />
      </label>
    );
  };

  return (
    <form
      className={s.card}
      onSubmit={(e) => {
        e.preventDefault();
        if (surface.actions.some((a) => a.id === "submit")) void press("submit");
      }}
    >
      <h3>{surface.title}</h3>
      {surface.components.map(field)}
      {answered ? (
        <p className={s.caption}>{answered.action === "cancel" ? "You declined." : answered.action === "done" ? "You said done." : "Sent."}</p>
      ) : (
        <div className={s.actions}>
          {surface.actions.map((a) => (
            <button key={a.id} type={a.id === "submit" ? "submit" : "button"} className={a.id === "cancel" ? s.ghost : undefined} disabled={busy}
              onClick={a.id === "submit" ? undefined : () => void press(a.id)}>
              {a.label}
            </button>
          ))}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
