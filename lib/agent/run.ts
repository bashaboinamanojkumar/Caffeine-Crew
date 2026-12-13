// One chore run: Notte session on the user's profile -> LLM tool loop -> verify -> stop session -> learn.
import { generateText, stepCountIs, hasToolCall } from "ai";
import { model } from "../llm";
import { notte, ensureProfile, startAgentSession, stopSession } from "../notte";
import { initTracing, observe, updateCurrentTrace, getCurrentTraceId, flushTraces } from "../tracing";
import { read, update, id, now, type Run } from "../store";
import { getChore } from "./chores";
import { buildTools, type ToolCtx } from "./tools";
import { learnFromRun, recallForRun } from "./learn";
import { notify } from "../adapters/notify";
import { config } from "../config";
import { preloadVaultSecrets, vaultLoginHint } from "../vault";
import { clearSecrets } from "../react-agent/secrets";

const SYSTEM = `You are a careful personal agent that does chores in a real browser on the user's behalf.
- Start with observe. Only use targets exactly as listed by the latest observe (element ids or formFields selectors). Never invent selectors.
- Before clicking anything that sends money, submits a payment, cancels, or disputes, call request_approval with the exact payee and amount shown on the page. If it is not approved, stop.
- Never invent data. If you are logged out or blocked, call finish with success=false and say what the human must do.
- Finish with finish(success, summary). Be honest: success only if the page confirms it.`;

export type RunOptions = {
  userId?: string;
  maxSteps?: number;
  onStart?: (run: Run) => void;
  /** Override the chore's invoice id (scripts/eval.ts gives each live eval run its own bill). */
  invoiceId?: string;
};

export async function runChore(choreId: string, opts: RunOptions = {}): Promise<Run> {
  initTracing();
  const chore = getChore(choreId);
  const userId = opts.userId ?? "me";
  const profileId = await ensureProfile(userId);
  const run: Run = { id: id("run"), userId, choreId, status: "running", steps: [], startedAt: now() };
  update((db) => void db.runs.push(run));
  const patch = (p: Partial<Run>) =>
    update((db) => Object.assign(db.runs.find((r) => r.id === run.id)!, p));

  await observe({ name: `chore.${choreId}`, type: "agent", userId, sessionId: run.id }, async () => {
    patch({ traceId: getCurrentTraceId() });
    const { sessionId, viewerUrl } = await startAgentSession(profileId).catch((error) => {
      patch({ status: "failed", endedAt: now(), error: "Could not start the browser. Try again." });
      throw error;
    });
    patch({ sessionId, viewerUrl });
    updateCurrentTrace({ tags: [choreId], metadata: { notteSessionId: sessionId, profileId } });
    opts.onStart?.(read().runs.find((r) => r.id === run.id)!);
    await notify(`Starting "${chore.title}". Watch live: ${config.appUrl}`);

    const ctx: ToolCtx = { runId: run.id, sessionId, elements: new Map(), invoiceId: opts.invoiceId ?? chore.payment?.invoiceId };
    try {
      await notte().sessions.execute(sessionId, { type: "goto", url: chore.startUrl });
      const lessons = await recallForRun(run, chore.task).catch(() => [] as string[]);
      // A saved login from the user's Notte vault lets the agent sign in again when the session expired.
      // The model gets placeholders only; tools.ts fill swaps in the values (lib/vault.ts).
      const saved = await preloadVaultSecrets(run.id, chore.loginUrl, userId).catch((e) => void console.warn("[vault]", e instanceof Error ? e.message : e));
      const result = await generateText({
        model: model(),
        system: SYSTEM + (lessons.length ? `\n\nLessons from your previous runs of this chore:\n- ${lessons.join("\n- ")}` : ""),
        prompt: saved ? `${chore.task}\n\n${vaultLoginHint(saved)}` : chore.task,
        tools: buildTools(ctx),
        stopWhen: [stepCountIs(opts.maxSteps ?? 30), hasToolCall("finish")],
      });
      // Don't trust the agent's word: ask Notte whether the final page confirms it.
      const { probability } = await notte().sessions.check(sessionId, { question: chore.successCheck });
      const verified = probability >= 0.5;
      // The page check is the source of truth. A model that pays but forgets to call finish still succeeded;
      // a model that claims success on a page that doesn't confirm it did not.
      const success = verified && ctx.finished?.success !== false;
      // A commit click went through but the page never confirmed it: the money may have moved. Say so.
      const submitted = read().approvals.some((a) => a.runId === run.id && a.used);
      patch({
        status: success ? "succeeded" : "failed",
        summary: ctx.finished?.summary ?? result.text ?? "Stopped without calling finish.",
        error: success
          ? undefined
          : submitted
            ? "A payment was submitted but the page never confirmed it. Check account activity before paying again."
            : ctx.finished?.success && !verified
              ? `Agent claimed success but the page check failed (p=${probability.toFixed(2)}).`
              : undefined,
      });
    } catch (e) {
      patch({ status: "failed", error: e instanceof Error ? e.message : String(e) });
    } finally {
      clearSecrets(run.id);
      await stopSession(sessionId);
      patch({ endedAt: now() });
    }
  });

  const done = read().runs.find((r) => r.id === run.id)!;
  await notify(`${done.status === "succeeded" ? "Done" : "Failed"}: ${chore.title}. ${done.summary ?? done.error ?? ""}`);
  await learnFromRun(done).catch((e) => console.error("[learn]", e instanceof Error ? e.message : e));
  await flushTraces();
  return read().runs.find((r) => r.id === run.id)!;
}
