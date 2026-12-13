"use client";
import { Viewer } from "./Viewer";
import { SettingsButton } from "./Settings";
import { Roi } from "./Roi";
import { useCallback, useEffect, useState } from "react";

type Chore = { id: string; title: string; loginUrl: string };
type Step = { at: string; tool: string; input: unknown; output: unknown; blocked?: boolean };
type Run = { id: string; choreId: string; status: string; viewerUrl?: string; summary?: string; error?: string; steps: Step[]; stepCount?: number };
type Approval = { id: string; action: string; payee: string; amountUsd: number; reason: string };
type State = {
  aspectRatio: string;
  chores: Chore[];
  sites: { id: string; connectedAt?: string }[];
  runs: Run[];
  lessons: { text: string }[];
  messages: { channel: string; direction: string; text: string; mocked?: boolean }[];
  limits: { maxPerPaymentUsd: number; maxDailyUsd: number };
};

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => {
    if (!r.ok) throw new Error("Request failed");
    return r.json();
  });

export default function Home() {
  const [state, setState] = useState<State>();
  const [choreId, setChoreId] = useState<string>();
  const [login, setLogin] = useState<{ sessionId: string; viewerUrl: string; aspectRatio: string }>();
  const [run, setRun] = useState<Run>();
  const [approval, setApproval] = useState<Approval>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(() => fetch("/api/state").then((r) => r.json()).then(setState), []);
  useEffect(() => void refresh(), [refresh]);
  useEffect(() => {
    if (!choreId && state?.chores[0]) setChoreId(state.chores.find(c => c.id === state.runs[0]?.choreId)?.id ?? state.chores[0].id);
  }, [state, choreId]);
  // Pick up the latest run after a reload (or one started from Photon / the CLI).
  useEffect(() => {
    const latest = state?.runs[0];
    if (!run && latest) fetch(`/api/runs/${latest.id}`).then((r) => r.json()).then((r) => { setRun(r.run); setApproval(r.approval); });
  }, [state, run]);

  // Poll the active run.
  useEffect(() => {
    if (!run || run.status === "succeeded" || run.status === "failed") return;
    const t = setInterval(async () => {
      const r = await fetch(`/api/runs/${run.id}`).then((x) => x.json());
      setRun(r.run);
      setApproval(r.approval);
      if (r.run.status === "succeeded" || r.run.status === "failed") refresh();
    }, 1500);
    return () => clearInterval(t);
  }, [run, refresh]);

  async function perform(action: () => Promise<void>, failure: string) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  function connect() {
    return perform(async () => {
      setLogin(await post("/api/connect", { choreId }));
    }, "Couldn’t open the browser. Check your Notte key and try again.");
  }

  function save() {
    if (!login) return;
    return perform(async () => {
      await post("/api/connect/done", { sessionId: login.sessionId, choreId });
      setLogin(undefined);
      await refresh();
    }, "Couldn’t confirm the connection. Check the browser session.");
  }

  function start() {
    return perform(async () => {
      setRun(await post("/api/runs", { choreId }));
    }, "Couldn’t start the run. Check your connection and try again.");
  }

  function decide(approve: boolean) {
    if (!approval) return;
    return perform(async () => {
      await post(`/api/approvals/${approval.id}`, { approve });
      setApproval(undefined);
    }, "Couldn’t confirm your decision. Check the run status.");
  }

  if (!state) return <main>Loading workspace…</main>;
  const live = run && run.status !== "succeeded" && run.status !== "failed";
  const chore = state.chores.find(c => c.id === choreId);
  const connected = state.sites.some(s => s.id === choreId);
  const src = login?.viewerUrl ?? (live ? run.viewerUrl : undefined);
  const ratio = login?.aspectRatio ?? state.aspectRatio;
  const result = run?.choreId === choreId && !login ? run : undefined;

  return (
    <main>
      <header>
        <div className="brand"><span className="mark" aria-hidden="true" /> Personal agent</div>
        <div className="row"><span className="muted">Powered by <strong>Notte</strong></span><SettingsButton /></div>
      </header>
      <div className="workspace">
        <section className="browser" aria-label="Browser">
          <div className="bar">
            <span className="title"><span className="host">{chore && new URL(chore.loginUrl).hostname}</span></span>
            {src ? <a href={src} target="_blank" rel="noreferrer">Open full screen ↗</a>
              : <span className="size">{ratio.replace(" / ", " × ")}</span>}
          </div>
          {src ? <Viewer src={src} ratio={ratio} /> : (
            <div className="stage" style={{ aspectRatio: ratio }}>
              <div className="welcome">
                <svg width="108" height="90" viewBox="0 0 36 30" shapeRendering="crispEdges" aria-hidden="true">
                  <path fill="#dcdcef" d="M5 28h29v2H5z"/>
                  <g stroke="currentColor" strokeWidth="1">
                    <path fill="#bdbdc8" d="M9.5 20.5h17v5h-17z"/>
                    <rect x="7.5" y="1.5" width="21" height="22" rx="2" fill="#f4f4ee"/>
                    <rect x="10.5" y="4.5" width="15" height="12" rx="1" fill="#b8b7fa"/>
                    <path fill="#efefed" d="M7.5 25.5h21l2 3h-25z"/>
                    <path d="M14.5 8v3m7-3v3m-6 1v1.5h5V12M19 20.5h6M10 27.5h16" fill="none"/>
                  </g>
                  <path fill="#a7a7b2" d="M26 2h1v1h1v19h-1v1H9v-1h17z"/>
                  <path fill="#fff" d="M11 5h13v1H12v9h-1z"/>
                  <path fill="#008275" d="M11 19h2v2h-2z"/>
                </svg>
                <h1>{live ? "Starting browser…" : connected ? "Ready to run" : "Connect your account"}</h1>
                <p>{live ? "The live view will appear here." : connected ? "Watch the agent work here. You’ll review each payment before it goes through." : "Sign in once in a remote browser. Your agent will reuse the saved session."}</p>
                {!live && <button disabled={busy || !chore} onClick={connected ? start : connect}>
                  {busy ? "Opening…" : connected ? (result ? "Run again" : "Run chore") : "Open browser"} <span>→</span>
                </button>}
              </div>
            </div>
          )}
        </section>

        <aside>
          <div className="bar"><span className="title">Control panel</span></div>
          <section>
            <label htmlFor="chore">Chore</label>
            <select id="chore" value={choreId} disabled={busy || !!login || live}
              onChange={e => { setChoreId(e.target.value); setError(""); }}>
              {state.chores.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
            <div className="row">
              <span className={connected ? "connected" : "muted"}>● {login ? "Signing in" : connected ? "Connected" : "Not connected"}</span>
              {connected && !login && !live && <button className="link" disabled={busy} onClick={connect}>Reconnect</button>}
            </div>
            {login && <div className="stack">
              <p>Click the live view to take control. Sign in, then save your session here. On a phone, open full screen and rotate to landscape.</p>
              <button onClick={save} disabled={busy}>{busy ? "Saving…" : "Save login"}</button>
            </div>}
            {error && <p role="alert">{error}</p>}
          </section>
          {approval && <section className="approval" aria-live="polite">
            <h2>Payment approval</h2>
            <strong>Pay ${approval.amountUsd.toFixed(2)} to {approval.payee}?</strong>
            <p>{approval.reason}</p>
            <div className="row">
              <button className="ghost" disabled={busy} onClick={() => decide(false)}>Deny</button>
              <button disabled={busy} onClick={() => decide(true)}>Approve</button>
            </div>
          </section>}
          <section>
            <h2>Spending limits</h2>
            <div className="row"><span>Per payment</span><strong>${state.limits.maxPerPaymentUsd}</strong></div>
            <div className="row"><span>Per day</span><strong>${state.limits.maxDailyUsd}</strong></div>
          </section>
          <section>
            <h2>Activity</h2>
            {result ? <>
              <div className="row"><strong>{result.status.replace("_", " ")}</strong><span>{result.steps.length} steps</span></div>
              {(result.summary || result.error) && <p>{result.summary ?? result.error}</p>}
              <ol>{result.steps.slice(-8).map((s, i) => (
                <li key={i}>{s.tool}{s.blocked && " · blocked"} <code>{JSON.stringify(s.input)?.slice(0, 40)}</code></li>
              ))}</ol>
              <code>{result.id}</code>
            </> : <p>{login ? "Waiting for you to save your login." : "Agent steps and payment requests will appear here."}</p>}
          </section>
          {state.lessons.length > 0 && <section><h2>What it learned</h2>
            {state.lessons.map((l, i) => <p key={i}>{l.text}</p>)}
          </section>}
          {state.messages.length > 0 && <section><h2>Messages</h2>
            {state.messages.map((m, i) => <p key={i}>
              <strong>{m.channel}{m.mocked && " · mock"}</strong> {m.direction === "in" ? "← " : "→ "}{m.text.slice(0, 140)}
            </p>)}
          </section>}
        </aside>
      </div>
      <div className="workspace roi-wrap"><Roi /></div>
    </main>
  );
}
