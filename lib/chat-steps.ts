// The agent narrates every browser step ("Open the checkout…"). In the chat those notes are folded into
// one collapsed "Working · 12 steps" group instead of a bubble each. Client-safe: no Node imports.
import type { ChatEvent } from "./store";

/** A step note: the agent's own text during a run that isn't a purchase prompt or a form. lib/voice.ts skips the same ones. */
export const isStepNote = (ev: ChatEvent) => ev.role === "agent" && ev.kind === "text" && Boolean(ev.runId) && !ev.purchaseId && !ev.ui;

export type ChatItem = { kind: "event"; ev: ChatEvent } | { kind: "steps"; id: string; runId?: string; events: ChatEvent[] };

/** Consecutive step notes of the same run become one group; everything else stays as it is. */
export function foldSteps(events: ChatEvent[]): ChatItem[] {
  const out: ChatItem[] = [];
  for (const ev of events) {
    const last = out.at(-1);
    if (!isStepNote(ev)) out.push({ kind: "event", ev });
    else if (last?.kind === "steps" && last.runId === ev.runId) last.events.push(ev);
    else out.push({ kind: "steps", id: `steps_${ev.id}`, runId: ev.runId, events: [ev] });
  }
  return out;
}
