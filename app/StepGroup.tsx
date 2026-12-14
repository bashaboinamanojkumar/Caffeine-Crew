"use client";
// The agent's step notes, folded: closed by default, one line that says how far it got. Open it to read every step.
import type { ChatEvent } from "@/lib/store";
import st from "./steps.module.css";

export function StepGroup({ events, live }: { events: ChatEvent[]; live: boolean }) {
  const n = events.length;
  const last = events[n - 1];
  return (
    <details className={st.steps}>
      <summary>
        <span className={`${st.dot} ${live ? st.live : ""}`} aria-hidden="true" />
        <span className={st.title}>{live ? "Working" : "Worked through"} {n} step{n === 1 ? "" : "s"}</span>
        {live && last && <span className={st.latest}>{last.text}</span>}
        <span className={st.chev} aria-hidden="true" />
      </summary>
      <ol className={st.list}>
        {events.map((e) => <li key={e.id}>{e.text}</li>)}
      </ol>
    </details>
  );
}
