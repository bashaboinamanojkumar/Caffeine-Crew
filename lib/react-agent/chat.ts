// The human side of the ReAct loop: chat events, answers to asks, free-text notes, and the stop switch.
// Events live in db.json (so a reload shows the conversation); secrets never do (see secrets.ts).
import { read, update, id, now, type ChatEvent } from "../store";
import { decide } from "../trust/approvals";
import { stopSession } from "../notte";
import { validateAnswer, secretFieldNames, type Surface } from "./genui";
import { MASK, placeholder, putSecret, redact } from "./secrets";
import { relayEvent } from "../conversations";

const MAX_EVENTS = 500;

export function postEvent(e: Omit<ChatEvent, "id" | "at">): ChatEvent {
  // Events of a run belong to the run's conversation, so they show in that thread and reach its channel.
  const conversationId = e.conversationId ?? (e.runId ? read().runs.find((r) => r.id === e.runId)?.conversationId : undefined);
  const ev: ChatEvent = { ...(e.runId ? redact(e.runId, e) : e), ...(conversationId ? { conversationId } : {}), id: id("evt"), at: now() };
  update((db) => {
    db.chat.push(ev);
    if (db.chat.length > MAX_EVENTS) db.chat.splice(0, db.chat.length - MAX_EVENTS);
  });
  if (conversationId) relayEvent(ev);
  return ev;
}

export const chatEvents = (runId?: string) => read().chat.filter((e) => !runId || e.runId === runId);

// --- Stop switch ---------------------------------------------------------------------------------

type Live = { controller: AbortController; onStop: Array<() => Promise<unknown> | unknown> };
const g = globalThis as typeof globalThis & { __reactAgentLive?: Map<string, Live> };
const live = () => (g.__reactAgentLive ??= new Map());

/** Called by the loop when a run starts. The signal aborts every wait the moment someone says stop. */
export function registerRun(runId: string): AbortSignal {
  const l: Live = { controller: new AbortController(), onStop: [] };
  live().set(runId, l);
  return l.controller.signal;
}
export function onStop(runId: string, fn: () => Promise<unknown> | unknown) {
  live().get(runId)?.onStop.push(fn);
}
export function unregisterRun(runId: string) {
  live().delete(runId);
}

export const isStopRequested = (runId: string) => Boolean(read().runs.find((r) => r.id === runId)?.stopRequested);

/**
 * Stop a run: flag it in the store (other processes see it at their next check), deny its pending
 * approvals so nothing can be paid, abort its waits, and close its browser. Safe to call twice.
 */
export async function requestStop(runId: string, by: string): Promise<boolean> {
  const run = update((db) => {
    const r = db.runs.find((x) => x.id === runId);
    if (r && (r.status === "running" || r.status === "waiting_approval" || r.status === "waiting_input")) r.stopRequested = true;
    return r;
  });
  if (!run?.stopRequested) return false;
  for (const a of read().approvals.filter((x) => x.runId === runId && x.status === "pending")) decide(a.id, false, `stopped by ${by}`);
  const l = live().get(runId);
  if (l) {
    l.controller.abort(new StopError());
    await Promise.allSettled(l.onStop.map((fn: () => unknown) => fn()));
    return true;
  }
  // Not a chat run of this process (a classic run, or one whose process died): close its browser so it
  // can't click anything more, and end it here.
  if (run.sessionId) await stopSession(run.sessionId);
  update((db) => {
    const r = db.runs.find((x) => x.id === runId);
    if (r && r.status !== "succeeded" && r.status !== "failed") Object.assign(r, { status: "failed", stopped: true, summary: `Stopped by ${by}.`, endedAt: now() });
  });
  return true;
}

export class StopError extends Error {
  constructor() {
    super("Stopped by the human.");
    this.name = "StopError";
  }
}

/** "stop", "cancel", "STOP the bill payment", "don't pay": stop wins over anything else in the message. */
export const isStopIntent = (text: string) =>
  /\b(stop|cancel|abort|halt|kill)\b/i.test(text) || /\b(don'?t|do not|never) (pay|send|submit)\b/i.test(text);

const isLive = (status: string) => status === "running" || status === "waiting_approval" || status === "waiting_input";

/** Runs that are going. Several can run at once (one per conversation, up to MAX_PARALLEL_RUNS). */
export const activeRuns = () => {
  reapOrphans();
  return read().runs.filter((r) => isLive(r.status));
};

/** Did this process start the run (and is it still in its loop)? */
export const isRunLive = (runId: string) => live().has(runId);

/**
 * A chat run lives in the server process that started it. One the store still calls "running" that this
 * process doesn't know was cut off by a restart (a deploy, a crash): end it, deny its approvals and close
 * its browser, so it neither blocks new tasks nor shows "running" forever. 30 s of grace for a run that is
 * just starting.
 */
export function reapOrphans(graceMs = 30_000) {
  const known = live();
  const cutoff = Date.now() - graceMs;
  const orphans = read().runs.filter((r) => r.kind === "chat" && isLive(r.status) && !known.has(r.id) && Date.parse(r.startedAt) < cutoff);
  if (!orphans.length) return 0;
  const ids = new Set(orphans.map((r) => r.id));
  update((db) => {
    for (const r of db.runs)
      if (ids.has(r.id) && isLive(r.status))
        Object.assign(r, { status: "failed", error: "Interrupted: the app restarted while this was running. Ask again to retry.", endedAt: now() });
  });
  for (const a of read().approvals.filter((x) => ids.has(x.runId) && x.status === "pending")) decide(a.id, false, "the run was interrupted");
  for (const r of orphans) if (r.sessionId) void stopSession(r.sessionId).catch(() => {});
  return orphans.length;
}

// --- Asks and answers ----------------------------------------------------------------------------

export type Answer =
  | { action: "submit"; values: Record<string, string> }
  | { action: "done" }
  | { action: "cancel" }
  | { action: "timeout" };

/**
 * The human answers an ask or handoff. Secret values go to memory only; the store keeps "••••".
 * Returns a reason when the answer doesn't fit the form.
 */
export function answerEvent(
  runId: string,
  eventId: string,
  action: "submit" | "done" | "cancel",
  values: Record<string, unknown> = {},
  by = "web",
): { ok: true } | { ok: false; reason: string } {
  const ev = read().chat.find((e) => e.id === eventId && e.runId === runId);
  if (!ev || (ev.kind !== "ask" && ev.kind !== "handoff") || !ev.ui) return { ok: false, reason: "Nothing to answer." };
  if (ev.answer) return { ok: false, reason: "Already answered." };
  if (!ev.ui.actions.some((a) => a.id === action)) return { ok: false, reason: `"${action}" isn't an option here.` };
  let stored: Record<string, string> | undefined;
  if (action === "submit") {
    const v = validateAnswer(ev.ui, values);
    if (!v.ok) return v;
    const secret = new Set(secretFieldNames(ev.ui));
    stored = {};
    for (const [k, val] of Object.entries(v.values)) {
      if (secret.has(k)) {
        putSecret(runId, `${eventId}.${k}`, val);
        stored[k] = MASK;
      } else stored[k] = val;
    }
  }
  update((db) => {
    const e = db.chat.find((x) => x.id === eventId);
    if (e && !e.answer) e.answer = { at: now(), by, action, ...(stored ? { values: stored } : {}) };
  });
  return { ok: true };
}

/** Answer values as the agent sees them: secrets become placeholders the fill tool resolves. */
function forAgent(eventId: string, ui: Surface, values: Record<string, string>) {
  const secret = new Set(secretFieldNames(ui));
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, secret.has(k) ? placeholder(`${eventId}.${k}`) : v]));
}

export async function waitForAnswer(
  runId: string,
  eventId: string,
  opts: { signal?: AbortSignal; pollMs?: number; timeoutMs?: number } = {},
): Promise<Answer> {
  const deadline = Date.now() + (opts.timeoutMs ?? 10 * 60_000);
  while (Date.now() < deadline) {
    if (opts.signal?.aborted || isStopRequested(runId)) throw new StopError();
    const ev = read().chat.find((e) => e.id === eventId);
    if (ev?.answer) {
      if (ev.answer.action === "submit") return { action: "submit", values: forAgent(eventId, ev.ui!, ev.answer.values ?? {}) };
      return { action: ev.answer.action };
    }
    await sleep(opts.pollMs ?? 500, opts.signal);
  }
  return { action: "timeout" };
}

/** Free text the human typed while a run was going. The loop hands these to the model. */
export function userNotesSince(runId: string, seen: Set<string>): ChatEvent[] {
  const notes = read().chat.filter((e) => e.runId === runId && e.role === "user" && e.kind === "text" && !seen.has(e.id));
  for (const n of notes) seen.add(n.id);
  return notes;
}

export function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new StopError());
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new StopError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
