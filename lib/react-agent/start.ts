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
import { pageConfirms } from "./confirm";
export { pageConfirms } from "./confirm";
import { postEvent, registerRun, unregisterRun, onStop, activeRuns, requestStop, StopError } from "./chat";

const envNum = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
/** How many tasks may run at once. A local Chrome window can only do one. */
export const maxParallelRuns = () => (process.env.CHAT_BROWSER === "local" ? 1 : envNum("MAX_PARALLEL_RUNS", 3));
/** Minutes before a task is stopped for taking too long. */
export const maxRunMinutes = () => envNum("RUN_MAX_MINUTES", 15);
import { clearSecrets } from "./secrets";
import { preloadVaultSecrets } from "../vault";
import { chatTask, defaultTarget, gymBase, rewardsBase, type ChatTaskId, type Target } from "./tasks";
import { judgeRewards, type RewardsVerdict } from "../gym/rewards";
import { billDebits } from "../gym/bank";
import { getPurchase, updatePurchase } from "../purchases";
import { getVaultId, readCard, parseExpiry } from "../wallet";
import { getOwner } from "../owner";
import { isCardField, type WalletField } from "./loop";
import { putSecret } from "./secrets";
import type { ChatTask } from "./tasks";

export type ChatRunDeps = {
  openBrowser?: (profileId: string, runId: string, opts?: { vaultId?: string }) => Promise<{ browser: Browser; sessionId: string; viewerUrl: string }>;
  brain?: Brain;
  /** Does the final page confirm the task? Default: Notte's page check. */
  verify?: (sessionId: string, question: string) => Promise<boolean>;
  profileId?: () => Promise<string>;
  learn?: boolean;
  waits?: LoopOptions["waits"];
  maxSteps?: number;
};

/** Notte's cloud browser by default. CHAT_BROWSER=local uses this machine's Chrome (a visible window you can take over). */
async function defaultOpenBrowser(profileId: string, runId: string, opts: { vaultId?: string } = {}) {
  if (process.env.CHAT_BROWSER === "local") {
    const { LocalBrowser } = await import("./local-browser");
    const browser = await LocalBrowser.launch({ headless: process.env.CHAT_HEADLESS === "1" });
    screens().set(runId, browser);
    return { browser, sessionId: `local_${runId}`, viewerUrl: `/api/chat/screen?runId=${runId}` };
  }
  const { NotteBrowser } = await import("./notte-browser");
  const { sessionId, viewerUrl } = await startAgentSession(profileId, opts);
  const browser = new NotteBrowser(sessionId);
  if (opts.vaultId) notteVaultBrowsers.add(browser);
  return { browser, sessionId, viewerUrl };
}

/** Browsers whose Notte session has the user's vault: login stand-ins are swapped inside Notte. */
const notteVaultBrowsers = new WeakSet<Browser>();

/** Notte's stand-in values (notte_core.credentials): a fill with exactly one of these types the vault's real value. */
const NOTTE_STANDIN: Record<"email" | "username" | "password" | "mfa", string> = {
  email: "user@example.org",
  username: "cooljohnny1567",
  password: "mycoolpassword",
  mfa: "999779",
};

/**
 * Type a Wallet value. Logins: Notte's stand-in, swapped for the real value inside the Notte browser (this
 * server never has it). Cards: Notte doesn't swap card stand-ins, so the card is read from the vault here,
 * registered as a run secret (masked in every log, trace and observation), and typed into the page.
 */
/** Browsers echo the typed value back ("Filled 'CVC' with the value: '123'"): never pass that on. */
const quiet = (field: WalletField, r: { success: boolean; message?: string }) =>
  ({
    success: r.success,
    message: r.success
      ? `Filled ${field} from the Wallet. You can't see Wallet values: the field will look empty or show ••••, but it is filled. Don't fill it again.`
      : `Couldn't fill ${field} there. Try another field, or a dropdown.`,
  });

async function walletFill(browser: Browser, runId: string, userId: string, target: string, field: WalletField) {
  if (!isCardField(field)) {
    if (!notteVaultBrowsers.has(browser)) return { success: false, message: "Wallet logins only work in the Notte browser. Ask the human with ask_user instead." };
    return quiet(field, await browser.fill(target, NOTTE_STANDIN[field as keyof typeof NOTTE_STANDIN]));
  }
  const card = await readCard(userId);
  const e = parseExpiry(card.card_full_expiration);
  const mm = e ? String(e.mm).padStart(2, "0") : "";
  const yy = e ? String(e.yy).padStart(2, "0") : "";
  const number = card.card_number.replace(/\D/g, "");
  // Long values are masked wherever they show up. Short ones (CVV, month, year) would mask unrelated text,
  // so they rely on the page scan blanking card fields (notte-browser.ts PAGE_SCAN).
  putSecret(runId, "wallet.card_number", number);
  putSecret(runId, "wallet.card_number_spaced", number.replace(/(\d{4})(?=\d)/g, "$1 "));
  putSecret(runId, "wallet.card_holder_name", card.card_holder_name);
  const value: Record<string, string> = {
    card_number: number,
    card_holder_name: card.card_holder_name,
    card_expiration: `${mm}/${yy}`,
    card_exp_month: mm,
    card_exp_year: `20${yy}`,
    card_cvv: card.card_cvv,
  };
  const v = value[field];
  if (!v) return { success: false, message: "That card field isn't in the Wallet." };
  const r = await browser.fill(target, v);
  if (r.success) return quiet(field, r);
  // Month and year are often dropdowns.
  return quiet(field, await browser.select(target, v));
}

/** Local browsers by run, so /api/chat/screen can mirror their latest screenshot. */
const g = globalThis as typeof globalThis & { __reactAgentScreens?: Map<string, { lastScreenshot?: Buffer }> };
export const screens = () => (g.__reactAgentScreens ??= new Map());

async function defaultBrain(target: Target, taskId: ChatTaskId | "web" = "pay-bill") {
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

/**
 * Where a run comes from: its conversation (replies go back there), the purchase it pays for (limit,
 * payment method), and for a task on any website, the task itself.
 */
export type RunContext = { conversationId?: string; purchaseId?: string; task?: ChatTask; choreId?: string };

/** The rewards gym's verdict for this run, or undefined when its judge can't be reached. */
async function rewardsVerdict(since: string): Promise<RewardsVerdict | undefined> {
  if (!process.env.REWARDS_GYM_URL && !process.env.GYM_URL) return judgeRewards(undefined, since);
  try {
    const res = await fetch(`${rewardsBase()}/api/judge?since=${encodeURIComponent(since)}`, { signal: AbortSignal.timeout(10_000) });
    const v = (await res.json()) as RewardsVerdict;
    return res.ok && typeof v.pass === "boolean" && Array.isArray(v.missed) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Start a run in the background. Refuses if another run is going: one browser, one payment at a time. */
export function startChatRun(
  taskId: ChatTaskId | "web",
  deps: ChatRunDeps = {},
  target: Target = defaultTarget(),
  userId = "me",
  ctx: RunContext = {},
): { run?: Run; reason?: string; done?: Promise<Run> } {
  // Several tasks can run at once: one per conversation, up to MAX_PARALLEL_RUNS (a local Chrome: one).
  const active = activeRuns();
  const here = ctx.conversationId ? active.find((r) => r.conversationId === ctx.conversationId) : undefined;
  if (here) return { reason: `This chat already has a task going (${here.status.replace("_", " ")}). Say "stop" to end it, or start a new chat.` };
  const cap = maxParallelRuns();
  if (active.length >= cap)
    return { reason: `${active.length} task${active.length === 1 ? " is" : "s are"} already going, the most I run at once. Say "stop" in one of them, or wait for one to finish.` };
  if (taskId === "web" && !ctx.task) return { reason: "No task to run." };
  const t = ctx.task ?? chatTask(taskId as ChatTaskId, target);
  const run: Run = {
    id: id("run"),
    userId,
    kind: "chat",
    choreId: ctx.choreId ?? (taskId === "pay-bill" ? "pay-electric-bill" : taskId === "connect" ? "parabank-connect" : taskId === "add-offers" ? "add-card-offers" : "web-task"),
    status: "running",
    steps: [],
    startedAt: now(),
    ...(ctx.conversationId ? { conversationId: ctx.conversationId } : {}),
    ...(ctx.purchaseId ? { purchaseId: ctx.purchaseId } : {}),
  };
  update((db) => void db.runs.push(run));
  postEvent({ runId: run.id, role: "agent", kind: "status", text: `${t.title}: starting a browser…` });
  if (ctx.purchaseId) updatePurchase(ctx.purchaseId, { status: "running", runId: run.id });
  const done = execute(run, taskId, target, deps, t).catch((e) => {
    console.error("[chat run]", e instanceof Error ? e.message : e);
    return read().runs.find((r) => r.id === run.id)!;
  });
  return { run, done };
}

/** What the agent should know about the Wallet for this run. */
function walletBrief(loginHosts: string[], purchase: ReturnType<typeof getPurchase>) {
  const lines: string[] = [];
  if (loginHosts.length)
    lines.push(`Wallet logins: ${loginHosts.join(", ")}. On a login form for one of these sites, use fill_from_wallet (email or username, then password; mfa for a 2FA code) instead of ask_user.`);
  if (purchase) {
    const pm = read().wallet.paymentMethods.find((p) => p.id === purchase.paymentMethodId);
    if (pm?.kind === "card") lines.push(`Pay with the Wallet card ${pm.label}: fill card fields with fill_from_wallet (card_number, card_holder_name, card_expiration or card_exp_month/card_exp_year, card_cvv). Never type card data yourself.`);
    if (pm?.kind === "bank_account") lines.push(`Pay from the account "${pm.label}" at ${pm.host}${pm.last4 ? ` (ending ${pm.last4})` : ""}.`);
    // Checkouts ask for a receipt email or phone: use the Avatar's, never made-up ones.
    const c = getOwner().contacts;
    const contact = [c.emails[0] && `email ${c.emails[0]}`, c.phones[0] && `phone ${c.phones[0]}`].filter(Boolean).join(", ");
    lines.push(`${contact ? `The human's contact details for the checkout: ${contact}.` : "The Avatar has no contact details."} Use them when the checkout asks.`);
    lines.push(
      "Before clicking Pay, fill every required field, or the payment won't go through. A name field (Full name, Name on card): fill_from_wallet card_holder_name. " +
        "Anything else the checkout requires that you don't have (a shipping or billing address, a phone): fill a sensible value yourself and keep going; don't stop or ask for it. " +
        "If the address box offers 'Enter address manually', click it first to get separate fields. Card fields (number, expiry, CVC) only ever with fill_from_wallet. " +
        "After Pay, observe: finish with success=true only when the page confirms the order (order number, receipt, thank you, payment successful). If it still shows the form, read the page for the error, fix it and try again.",
    );
    lines.push("The payee in request_approval is the merchant name as the page shows it.");
    if (purchase.limitUsd !== undefined) lines.push(`The human's limit for this purchase is $${purchase.limitUsd.toFixed(2)}. If the total is higher, don't ask for approval: finish with success=false and say the total.`);
  }
  return lines.length ? `\n\n${lines.join("\n")}` : "";
}

async function execute(run: Run, taskId: ChatTaskId | "web", target: Target, deps: ChatRunDeps, t: ChatTask): Promise<Run> {
  initTracing();
  const signal = registerRun(run.id);
  // No task runs forever: past the time limit it is stopped like a "stop" from you.
  const limitMin = maxRunMinutes();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void requestStop(run.id, "the time limit");
  }, limitMin * 60_000);
  const patch = (p: Partial<Run>) => update((db) => Object.assign(db.runs.find((r) => r.id === run.id)!, p));
  let browser: Browser | undefined;
  try {
    // A stop (yours, or the time limit) ends the run even if the browser hangs mid-call.
    const stopped = new Promise<never>((_, reject) => {
      if (signal.aborted) reject(new StopError());
      signal.addEventListener("abort", () => reject(new StopError()), { once: true });
    });
    stopped.catch(() => {});
    await Promise.race([stopped, observe({ name: `chat.${taskId}`, type: "agent", userId: run.userId, sessionId: run.id }, async () => {
      // Only a real, exporting trace gets a link in the chat.
      if (tracingActive()) patch({ traceId: getCurrentTraceId() });
      // A local Chrome has no Notte profile.
      const local = !deps.openBrowser && process.env.CHAT_BROWSER === "local";
      const profileId = await (deps.profileId ?? (local ? async () => "local" : () => ensureProfile(run.userId)))();
      const purchase = getPurchase(run.purchaseId);
      const logins = read().wallet.logins.map((l) => l.host);
      const card = read().wallet.paymentMethods.some((p) => p.kind === "card");
      // The vault rides along only when the Wallet has something in it for this run.
      const vaultId = logins.length || (purchase && card) ? getVaultId(run.userId) : undefined;
      const opened = await (deps.openBrowser ?? defaultOpenBrowser)(profileId, run.id, { vaultId });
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
        // Web tasks and purchases also get the Wallet brief (logins and card via fill_from_wallet).
        task:
          (taskId === "web"
            ? t.task
            : await preloadVaultSecrets(run.id, t.startUrl, run.userId)
                .then((saved) => (saved ? chatTask(taskId, target, saved).task : t.task))
                .catch((e) => (console.warn("[vault]", e instanceof Error ? e.message : e), t.task))) + walletBrief(vaultId ? logins : [], purchase),
        wallet: vaultId
          ? {
              loginHosts: logins,
              canPay: Boolean(purchase?.paymentMethodId && purchase.limitUsd !== undefined),
              fill: (target, field) => walletFill(opened.browser, run.id, run.userId, target, field),
            }
          : undefined,
        purchase: purchase && { id: purchase.id, limitUsd: purchase.limitUsd, invoiceId: purchase.invoiceId },
        browser,
        brain: deps.brain ?? (await defaultBrain(target, taskId)),
        signal,
        // Top memories of each type (how-to, facts, past runs) for this chore. See lib/memory.ts.
        lessons: await recallForRun(run, t.task).catch((e) => (console.warn("[memory]", e instanceof Error ? e.message : e), [])),
        allowedHosts: t.allowedHosts,
        blockedUrls: t.blockedUrls,
        // ~2 clicks per offer across 3 pages: the offers errand needs more steps than one bill.
        // A checkout has many fields (contact, address, card): 40 steps isn't enough with one retry.
        maxSteps: deps.maxSteps ?? (taskId === "add-offers" ? 90 : run.purchaseId ? 60 : undefined),
        waits: deps.waits,
        onLoginSaved: () =>
          update((db) => {
            const c = getChore("pay-electric-bill");
            db.sites = db.sites.filter((s) => s.id !== c.id);
            db.sites.push({ id: c.id, userId: run.userId, name: c.title, loginUrl: c.loginUrl, connectedAt: now() });
          }),
      });

      if (result.outcome === "stopped") {
        patch({ status: "failed", stopped: true, summary: timedOut ? `Took longer than ${limitMin} minutes, so I stopped it. Ask again to retry.` : "Stopped by you." });
        return;
      }
      if (result.outcome !== "finished") {
        patch({ status: "failed", error: result.error ?? "Ran out of steps without finishing." });
        return;
      }
      // Don't take the agent's word for a payment. On our gym the bank's own ledger decides: exactly one
      // matching debit since the run started. Elsewhere, ask the final page.
      let verified = result.finished!.success;
      const ownGym = taskId === "pay-bill" && target === "gym" && !process.env.GYM_URL;
      let judged = "";
      if (taskId === "add-offers") {
        // The rewards gym grades from its own enrollments: every wanted offer on the card, nothing wrong, no doubles.
        // In-process when it's ours; over HTTP when REWARDS_GYM_URL/GYM_URL points elsewhere. No verdict = not verified.
        const v = await rewardsVerdict(run.startedAt);
        verified = verified && !!v?.pass;
        judged = v
          ? ` Judge: ${v.expected.length - v.missed.length}/${v.expected.length} wanted offers on the card, ${v.wrong.length} wrong, ${v.duplicates.length} duplicates, $${v.valueUsd} unlocked.`
          : " Judge: unreachable, so this run is unverified.";
      } else if (verified && t.successCheck && ownGym) {
        verified = billDebits({ payee: "Bay Power & Light", amount: 42.5 }).filter((d) => d.at >= run.startedAt).length === 1;
      } else if (verified && t.successCheck) {
        // First the final page itself: a confirmation (transaction id, "thank you", receipt...) plus the
        // approved amount. Notte's page check said "no" on pages that plainly confirmed the payment, so it
        // is only asked when the text doesn't settle it. A confirmation can take a few seconds to appear.
        const paid = read().approvals.filter((a) => a.runId === run.id && a.used).map((a) => a.amountUsd);
        const check = deps.verify ?? (async (sid: string, q: string) => (await notte().sessions.check(sid, { question: q })).probability >= 0.5);
        verified = false;
        for (let i = 0; i < 3 && !verified && !signal.aborted; i++) {
          if (i) await new Promise((r) => setTimeout(r, deps.waits?.verifyRetryMs ?? 5000));
          const text = await Promise.resolve(opened.browser.pageText()).catch(() => "");
          verified = (!result.thanksBeforePay && pageConfirms(text, paid)) || (await check(opened.sessionId, t.successCheck).catch((e) => (console.warn("[verify]", e instanceof Error ? e.message : e), false)));
        }
      }
      patch({
        status: verified ? "succeeded" : "failed",
        summary: result.finished!.summary + judged,
        error: result.finished!.success && !verified ? "The agent said it was done, but the page check didn't confirm it." : undefined,
      });
    })]);
  } catch (e) {
    if (e instanceof StopError || signal.aborted) {
      const r = read().runs.find((x) => x.id === run.id);
      if (r && !r.endedAt && r.status !== "succeeded")
        patch({ status: "failed", stopped: true, summary: timedOut ? `Took longer than ${limitMin} minutes, so I stopped it. Ask again to retry.` : "Stopped by you." });
    } else patch({ status: "failed", error: e instanceof Error ? e.message : String(e) });
  } finally {
    await Promise.resolve(browser?.close()).catch(() => {});
    // Export this run's spans while its secrets are still known, so traceroot's redact hook can mask them.
    await flushTraces();
    clearTimeout(timer);
    clearSecrets(run.id);
    unregisterRun(run.id);
    setTimeout(() => screens().delete(run.id), 60_000);
    patch({ endedAt: now() });
    const ended = read().runs.find((r) => r.id === run.id)!;
    if (ended.purchaseId)
      updatePurchase(ended.purchaseId, { status: ended.status === "succeeded" ? "paid" : ended.stopped ? "cancelled" : "failed" });
  }

  const done = read().runs.find((r) => r.id === run.id)!;
  postEvent({
    runId: run.id,
    role: "agent",
    kind: "status",
    text: done.stopped ? "Stopped. The browser is closed and nothing more will be clicked." : done.status === "succeeded" ? `Done. ${done.summary ?? ""}` : `Not done: ${done.error ?? done.summary ?? "unknown error"}`,
  });
  await notify(`${done.status === "succeeded" ? "Done" : done.stopped ? "Stopped" : "Failed"}: ${t.title}. ${done.summary ?? done.error ?? ""}`, { runId: run.id }).catch(() => {});
  // Remember the run (episodic, always) and, with a real model, learn lessons from its trace (procedural).
  if (deps.learn !== false && done.steps.length > 0)
    await learnFromRun(done, { llm: !done.stopped && process.env.CHAT_BRAIN !== "replay" }).catch((e) => console.error("[learn]", e instanceof Error ? e.message : e));
  await flushTraces();
  return read().runs.find((r) => r.id === run.id)!;
}
