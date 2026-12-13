// "Read your own traces and do better next time." Now backed by the agent's memory (lib/memory.ts).
//
// Run start: recallForRun() puts the top items of each memory type (how-to, facts, past runs) for this
// chore and task into the agent's context. Each one recalled is reinforced, so useful memories stay.
// Run end: learnFromRun() writes one episodic item (what happened, from the run record and the bank's
// approvals, no model call) and, when a model is available, reads the trace and writes up to 3 new
// procedural lessons and up to 2 semantic facts about the user. The user adds facts too ("remember that…"
// in the chat, or the Memory tab). Every write is redacted: no password, one-time code or key lands in memory.
//
// traceroot gets a span for each recall and write, listing memory ids and types only, never the content.
import { generateText, Output } from "ai";
import { z } from "zod";
import { model } from "../llm";
import { fetchTrace, observe, updateCurrentSpan } from "../tracing";
import { read, type Run } from "../store";
import { chores } from "./chores";
import { addMemory, asContext, peek, recall, type Memory } from "../memory";

const MAX_LESSONS = 8;

/** The procedural lessons we already have for this chore. Read-only: no reinforcement. */
export function lessonsFor(choreId: string): string[] {
  return peek({ type: "procedural", scope: choreId }).slice(-MAX_LESSONS).map((m) => m.content);
}

const spanMeta = (items: Pick<Memory, "id" | "type">[]) => ({
  count: items.length,
  ids: items.map((m) => m.id),
  types: items.map((m) => m.type),
});

/** What the agent remembers going into a run, as prompt lines. Reinforces what it returns. */
export async function recallForRun(run: Pick<Run, "id" | "userId" | "choreId">, task: string): Promise<string[]> {
  return observe({ name: "memory.recall", type: "tool", captureOutput: false, metadata: { scope: run.choreId } }, () => {
    const { items, archived } = recall({ query: task, scope: run.choreId, userId: run.userId });
    updateCurrentSpan({ metadata: { ...spanMeta(items), archived } });
    return asContext(items);
  });
}

/** One line on what happened in a run. Built from the run record and its approvals, both already free of secrets. */
export function episodeFor(run: Run): string {
  const title = chores.find((c) => c.id === run.choreId)?.title ?? run.choreId;
  const day = new Date(run.startedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const outcome = run.stopped ? "stopped by you" : run.status === "succeeded" ? "done" : run.status === "failed" ? "failed" : run.status.replace("_", " ");
  const parts = [`${day}, ${title}: ${outcome} after ${run.steps.length} step${run.steps.length === 1 ? "" : "s"}.`];
  for (const a of read().approvals.filter((x) => x.runId === run.id)) {
    if (a.used) parts.push(`Paid ${a.payee} $${a.amountUsd.toFixed(2)}${a.invoiceId ? ` (invoice ${a.invoiceId})` : ""}.`);
    else if (a.status === "denied") parts.push(`You denied paying ${a.payee} $${a.amountUsd.toFixed(2)}.`);
  }
  const asks = run.steps.filter((s) => s.tool === "ask_user");
  if (asks.some((s) => /otp|one[- ]time|verification|code/i.test(JSON.stringify(s.input)))) parts.push("A one-time code was needed.");
  else if (asks.length) parts.push(`Asked you for input ${asks.length === 1 ? "once" : `${asks.length} times`}.`);
  if (run.steps.some((s) => s.tool === "handoff")) parts.push("Handed the browser to you.");
  const why = run.status === "succeeded" ? run.summary : (run.error ?? run.summary);
  if (why) parts.push(why.length > 160 ? `${why.slice(0, 157)}…` : why);
  return parts.join(" ");
}

type Learned = { lessons: string[]; facts?: string[] };

async function lessonsFromTrace(run: Run): Promise<Learned> {
  const trace = run.traceId ? await fetchTrace(run.traceId) : undefined;
  const evidence = JSON.stringify(trace ?? { steps: run.steps, status: run.status, summary: run.summary, error: run.error }).slice(0, 30_000);
  const { output: object } = await generateText({
    model: model(),
    output: Output.object({ schema: z.object({ lessons: z.array(z.string()).max(3), facts: z.array(z.string()).max(2) }) }),
    prompt: `You are reviewing a browser agent's run of the chore "${run.choreId}" (outcome: ${run.status}).
Existing lessons: ${JSON.stringify(lessonsFor(run.choreId))}
Known facts about the user: ${JSON.stringify(peek({ type: "semantic", userId: run.userId }).map((m) => m.content))}
Trace:
${evidence}

Write up to 3 NEW, short, concrete lessons that would make the next run faster or safer
(e.g. which element to use, a step to skip, a trap to avoid). Skip anything already covered. Return [] if nothing new.
Also write up to 2 NEW stable facts or preferences about the user that the run showed (e.g. who their electric
company is, which account they pay from, how they like to approve). Return [] if none.
Never include passwords, one-time codes, account numbers or other personal values.`,
  });
  return object;
}

/**
 * After a run: remember what happened (episodic) and, if `llm` is on, what to do better (procedural).
 * Returns the new lessons, as before.
 */
export async function learnFromRun(run: Run, opts: { llm?: boolean; lessons?: (run: Run) => Promise<Learned | string[]> } = {}): Promise<string[]> {
  return observe({ name: "memory.write", type: "tool", captureOutput: false, sessionId: run.id, userId: run.userId, metadata: { scope: run.choreId } }, async () => {
    const written: Memory[] = [];
    const episode = addMemory({ type: "episodic", content: episodeFor(run), source: run.id, runId: run.id, userId: run.userId, scope: run.choreId });
    if (episode) written.push(episode);
    if (opts.llm !== false) {
      const out = await (opts.lessons ?? lessonsFromTrace)(run).catch((e) => (console.error("[learn]", e instanceof Error ? e.message : e), [] as string[]));
      const learned: Learned = Array.isArray(out) ? { lessons: out } : out;
      for (const text of learned.lessons) {
        const m = addMemory({ type: "procedural", content: text, source: run.id, runId: run.id, userId: run.userId, scope: run.choreId });
        if (m) written.push(m);
      }
      // Facts hold for every chore, so no scope.
      for (const text of learned.facts ?? []) {
        const m = addMemory({ type: "semantic", content: text, source: run.id, runId: run.id, userId: run.userId });
        if (m) written.push(m);
      }
    }
    updateCurrentSpan({ metadata: spanMeta(written) });
    return written.filter((m) => m.type === "procedural").map((m) => m.content);
  });
}
