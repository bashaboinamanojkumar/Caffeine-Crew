// Start a chat run: create the run, open a Notte browser on the user's profile, run the ReAct loop,
// verify, close the browser and forget the secrets. Returns at once; the chat polls the run's events.
import { read, update, id, now, type Run } from "../store";
import { ensureProfile, startAgentSession, notte } from "../notte";
import { initTracing, observe, getCurrentTraceId, flushTraces, tracingActive } from "../tracing";
import { recallForRun, learnFromRun } from "../agent/learn";
import { notify } from "../adapters/notify";
import { getChore } from "../agent/chores";
import type { Browser } from "./browser";
import { runReactLoop, type Brain, type LoopOptions } from "./loop";
import { postEvent, registerRun, unregisterRun, onStop, activeRuns } from "./chat";
import { clearSecrets } from "./secrets";
import { preloadVaultSecrets } from "../vault";
import { chatTask, defaultTarget, gymBase, type ChatTaskId, type Target } from "./tasks";
import { judgeRewards } from "../gym/rewards";
import { billDebits } from "../gym/bank";

export type ChatRunDeps = {
  openBrowser?: (profileId: string, runId: string) => Promise<{ browser: Browser; sessionId: string; viewerUrl: string }>;
  brain?: Brain;
  /** Does the final page confirm the task? Default: Notte's page check. */
  verify?: (sessionId: string, question: string) => Promise<boolean>;
  profileId?: () => Promise<string>;
  learn?: boolean;
  waits?: LoopOptions["waits"];
  maxSteps?: number;
};

/** Notte's cloud browser by default. CHAT_BROWSER=local uses this machine's Chrome (a visible window you can take over). */
async function defaultOpenBrowser(profileId: string, runId: string) {
  if (process.env.CHAT_BROWSER === "local") {
    const { LocalBrowser } = await import("./local-browser");
    const browser = await LocalBrowser.launch({ headless: process.env.CHAT_HEADLESS === "1" });
    screens().set(runId, browser);
    return { browser, sessionId: `local_${runId}`, viewerUrl: `/api/chat/screen?runId=${runId}` };
  }
  const { NotteBrowser } = await import("./notte-browser");
  const { sessionId, viewerUrl } = await startAgentSession(profileId);
  return { browser: new NotteBrowser(sessionId), sessionId, viewerUrl };
}

/** Local browsers by run, so /api/chat/screen can mirror their latest screenshot. */
const g = globalThis as typeof globalThis & { __reactAgentScreens?: Map<string, { lastScreenshot?: Buffer }> };
export const screens = () => (g.__reactAgentScreens ??= new Map());

async function defaultBrain(target: Target, taskId: ChatTaskId = "pay-bill") {
  if (process.env.CHAT_BRAIN === "replay" && taskId === "add-offers") {
    const { rewardsReplayBrain } = await import("./rewards-brain");
    return rewardsReplayBrain();
  }
  // Rehearsal without model calls: a rule-based stand-in that only knows Bay Bank.
  if (process.env.CHAT_BRAIN === "replay" && target === "gym") {
    const { replayBrain } = await import("./replay-brain");
    return replayBrain(gymBase());
  }
  const { llmBrain } = await import("./brain");
  return llmBrain();
}

/** Start a run in the background. Refuses if another run is going: one browser, one payment at a time. */
export function startChatRun(
  taskId: ChatTaskId,
  deps: ChatRunDeps = {},
  target: Target = defaultTarget(),
  userId = "me",
): { run?: Run; reason?: string; done?: Promise<Run> } {
  const busy = activeRuns()[0];
  if (busy) return { reason: `A run is already going (${busy.status.replace("_", " ")}). Say "stop" to end it first.` };
  const t = chatTask(taskId, target);
  const run: Run = {
    id: id("run"),
    userId,
    kind: "chat",
    choreId: taskId === "pay-bill" ? "pay-electric-bill" : taskId === "add-offers" ? "add-card-offers" : "parabank-connect",
    status: "running",
    steps: [],
    startedAt: now(),
  };
  update((db) => void db.runs.push(run));
  postEvent({ runId: run.id, role: "agent", kind: "status", text: `${t.title}: starting a browser…` });
  const done = execute(run, taskId, target, deps).catch((e) => {
    console.error("[chat run]", e instanceof Error ? e.message : e);
    return read().runs.find((r) => r.id === run.id)!;
  });
  return { run, done };
}

async function execute(run: Run, taskId: ChatTaskId, target: Target, deps: ChatRunDeps): Promise<Run> {
  initTracing();
  const t = chatTask(taskId, target);
  const signal = registerRun(run.id);
  const patch = (p: Partial<Run>) => update((db) => Object.assign(db.runs.find((r) => r.id === run.id)!, p));
  let browser: Browser | undefined;
  try {
    await observe({ name: `chat.${taskId}`, type: "agent", userId: run.userId, sessionId: run.id }, async () => {
      // Only a real, exporting trace gets a link in the chat.
      if (tracingActive()) patch({ traceId: getCurrentTraceId() });
      // A local Chrome has no Notte profile.
      const local = !deps.openBrowser && process.env.CHAT_BROWSER === "local";
      const profileId = await (deps.profileId ?? (local ? async () => "local" : () => ensureProfile(run.userId)))();
      const opened = await (deps.openBrowser ?? defaultOpenBrowser)(profileId, run.id);
      browser = opened.browser;
      patch({ sessionId: opened.sessionId, viewerUrl: opened.viewerUrl });
      onStop(run.id, () => browser?.close());
      if (signal.aborted) return;
      await browser.goto(t.startUrl);
      postEvent({ runId: run.id, role: "agent", kind: "status", text: "Browser is up. Watch it live; I'll ask here when I need you." });

      const result = await runReactLoop({
        runId: run.id,
        // A saved login from the user's Notte vault, as placeholders only (lib/vault.ts): the sign-in steps use it,
        // including signing back in when the session expires mid-run. None = ask the human as before.
        task: await preloadVaultSecrets(run.id, t.startUrl, run.userId)
          .then((saved) => (saved ? chatTask(taskId, target, saved).task : t.task))
          .catch((e) => (console.warn("[vault]", e instanceof Error ? e.message : e), t.task)),
        browser,
        brain: deps.brain ?? (await defaultBrain(target, taskId)),
        signal,
        // Top memories of each type (how-to, facts, past runs) for this chore. See lib/memory.ts.
        lessons: await recallForRun(run, t.task).catch((e) => (console.warn("[memory]", e instanceof Error ? e.message : e), [])),
        allowedHosts: t.allowedHosts,
        blockedUrls: t.blockedUrls,
        // ~2 clicks per offer across 3 pages: the offers errand needs more steps than one bill.
        maxSteps: deps.maxSteps ?? (taskId === "add-offers" ? 90 : undefined),
        waits: deps.waits,
        onLoginSaved: () =>
          update((db) => {
            const c = getChore("pay-electric-bill");
            db.sites = db.sites.filter((s) => s.id !== c.id);
            db.sites.push({ id: c.id, userId: run.userId, name: c.title, loginUrl: c.loginUrl, connectedAt: now() });
          }),
      });

      if (result.outcome === "stopped") {
        patch({ status: "failed", stopped: true, summary: "Stopped by you." });
        return;
      }
      if (result.outcome !== "finished") {
        patch({ status: "failed", error: result.error ?? "Ran out of steps without finishing." });
        return;
      }
      // Don't take the agent's word for a payment. On our gym the bank's own ledger decides: exactly one
      // matching debit since the run started. Elsewhere, ask the final page.
      let verified = result.finished!.success;
      const ownGym = target === "gym" && !process.env.GYM_URL;
      let judged = "";
      if (taskId === "add-offers") {
        if (!process.env.REWARDS_GYM_URL && !process.env.GYM_URL) {
          // The rewards gym grades from its own enrollments: every wanted offer on the card, nothing wrong, no doubles.
          const v = judgeRewards(undefined, run.startedAt);
          verified = verified && v.pass;
          judged = ` Judge: ${v.expected.length - v.missed.length}/${v.expected.length} wanted offers on the card, ${v.wrong.length} wrong, ${v.duplicates.length} duplicates, $${v.valueUsd} unlocked.`;
        }
      } else if (verified && t.successCheck && ownGym) {
        verified = billDebits({ payee: "Bay Power & Light", amount: 42.5 }).filter((d) => d.at >= run.startedAt).length === 1;
      } else if (verified && t.successCheck) {
        verified = await (deps.verify ?? (async (sid, q) => (await notte().sessions.check(sid, { question: q })).probability >= 0.5))(opened.sessionId, t.successCheck).catch(
          () => false,
        );
      }
      patch({
        status: verified ? "succeeded" : "failed",
        summary: result.finished!.summary + judged,
        error: result.finished!.success && !verified ? "The agent said it was done, but the page check didn't confirm it." : undefined,
      });
    });
  } catch (e) {
    patch({ status: "failed", error: e instanceof Error ? e.message : String(e) });
  } finally {
    await Promise.resolve(browser?.close()).catch(() => {});
    // Export this run's spans while its secrets are still known, so traceroot's redact hook can mask them.
    await flushTraces();
    clearSecrets(run.id);
    unregisterRun(run.id);
    setTimeout(() => screens().delete(run.id), 60_000);
    patch({ endedAt: now() });
  }

  const done = read().runs.find((r) => r.id === run.id)!;
  postEvent({
    runId: run.id,
    role: "agent",
    kind: "status",
    text: done.stopped ? "Stopped. The browser is closed and nothing more will be clicked." : done.status === "succeeded" ? `Done. ${done.summary ?? ""}` : `Not done: ${done.error ?? done.summary ?? "unknown error"}`,
  });
  await notify(`${done.status === "succeeded" ? "Done" : done.stopped ? "Stopped" : "Failed"}: ${t.title}. ${done.summary ?? done.error ?? ""}`).catch(() => {});
  // Remember the run (episodic, always) and, with a real model, learn lessons from its trace (procedural).
  if (deps.learn !== false && done.steps.length > 0)
    await learnFromRun(done, { llm: !done.stopped && process.env.CHAT_BRAIN !== "replay" }).catch((e) => console.error("[learn]", e instanceof Error ? e.message : e));
  await flushTraces();
  return read().runs.find((r) => r.id === run.id)!;
}
