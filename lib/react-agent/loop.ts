// The ReAct loop: observe -> reason -> act (one tool) -> observe ... until finish, stop or the step cap.
//
// Like a person using a browser with a friend on chat: look at the page (screenshot + fields), decide one
// thing to do, do it, look again. When the agent needs something only the human has (a password, a one-time
// code, a decision) it asks in the chat with a small form and waits. When the page is a CAPTCHA or bot
// check, the loop itself hands the browser to the human and waits; the model never gets to try.
//
// The model and the browser are injected (Brain, Browser), so the whole loop runs offline in tests.
// Trust rules are enforced here in code, not in the prompt:
// - commit clicks (Pay, Send, Submit...) need an approved, unused approval, and the page must still show
//   the approved payee and amount at click time;
// - password fields only accept a secret placeholder from ask_user, never a value the model typed;
// - goto stays on the allowed hosts;
// - "stop" in the chat halts the loop, even while it waits on a human or an approval.
import { pageConfirms, pageProblems } from "./confirm";
import { z } from "zod";
import { read, update, now } from "../store";
import { accountMismatch, formMismatch, isSensitiveLabel, pageMismatch } from "../trust/policy";
import { consumeApproval, requestApproval } from "../trust/approvals";
import { getLimits } from "../trust/limits";
import { config } from "../config";
import type { Browser, PageState } from "./browser";
import { askInputSchema, askToSurface, handoffSurface, type AskInput } from "./genui";
import { postEvent, waitForAnswer, requestStop, isStopRequested, userNotesSince, StopError } from "./chat";
import { MASK, hasPlaceholder, redact, resolveSecrets } from "./secrets";
import { detectCaptcha, detectSiteError, isPasswordField } from "./detect";
import { observe as traced, updateCurrentSpan } from "../tracing";
import { skillsFor, type Skill } from "./skills";

/** Values the Wallet can type for the agent (lib/wallet.ts). The model names the field; it never sees the value. */
/** Card fields take Wallet values only: the agent never types card data itself. */
export const CARD_LABEL = /card ?number|cc-?(num|exp|csc)|\bcvc\b|\bcvv\b|\bcsc\b|security code|expir|exp(iry)? ?(date|month|year)|\bmm ?\/ ?yy\b/i;
const CARD_BLOCK = "That's a card field. Use fill_from_wallet (card_number, card_expiration or card_exp_month/card_exp_year, card_cvv). If the Wallet has no card for this purchase, stop and say so.";

export const WALLET_FIELDS = ["email", "username", "password", "mfa", "card_number", "card_holder_name", "card_expiration", "card_exp_month", "card_exp_year", "card_cvv"] as const;
export type WalletField = (typeof WALLET_FIELDS)[number];
/** Labels of contact and address fields: never the place for a card value. */
const NOT_CARD = /phone|e-?mail|address|city|\bzip\b|postal|country|state/i;
export const isCardField = (f: WalletField) => f.startsWith("card_");
/** Which Wallet card value a field takes, from its label ("Expiration (MM/YY)" -> card_expiration). */
export function cardFieldFor(label: string): WalletField | undefined {
  if (/\bcvc\b|\bcvv\b|\bcsc\b|security code|cc-?csc/i.test(label)) return "card_cvv";
  if (/exp|\bmm ?\/ ?yy\b/i.test(label)) return /month/i.test(label) ? "card_exp_month" : /year/i.test(label) ? "card_exp_year" : "card_expiration";
  if (/card ?number|cc-?num/i.test(label)) return "card_number";
  return undefined;
}
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

const note = z.string().max(200).optional().describe("One short sentence for the human: what you're doing and why.");

/** Tool inputs. The LLM brain turns these into tool definitions; the loop validates every call with them. */
export const toolSchemas = {
  observe: z.object({ note }),
  goto: z.object({ url: z.string().url(), note }),
  fill: z.object({ target: z.string().min(1), value: z.string(), note }),
  select: z.object({ target: z.string().min(1), option: z.string(), note }),
  click: z.object({ target: z.string().min(1), note }),
  // No Enter: it could submit a payment without the approval a click needs.
  press_key: z.object({ key: z.enum(["Escape", "Tab", "PageDown", "PageUp"]), note }),
  ask_user: askInputSchema.extend({ note }),
  handoff: z.object({ title: z.string().max(80), reason: z.string().max(300), note }),
  request_approval: z.object({
    action: z.string().describe("e.g. 'bill payment'"),
    payee: z.string(),
    amountUsd: z.number(),
    reason: z.string().describe("One line the human will read."),
    note,
  }),
  save_login: z.object({ note }),
  fill_from_wallet: z.object({
    target: z.string().min(1),
    field: z.enum(WALLET_FIELDS).describe("Which Wallet value to type: a login field for this site, or a card field."),
    note,
  }),
  finish: z.object({ success: z.boolean(), summary: z.string(), note }),
} as const;
export type ToolName = keyof typeof toolSchemas;

export const toolDescriptions: Record<ToolName, string> = {
  observe: "Look at the page again: URL, text, form fields (CSS selectors) and a screenshot.",
  goto: "Open a URL (only on the site of this chore).",
  fill: "Type into an input. target = an id from Elements (like I3) or a selector from Form fields, copied exactly from the latest page. For passwords and codes, use the {{secret:...}} placeholder ask_user gave you.",
  select: "Pick a dropdown option by its visible text.",
  click: "Click an element. target = an id from Elements (like B2) or a listed selector. Pay/Send/Submit buttons need an approved request_approval first.",
  press_key: "Press one key on the page, e.g. Escape to close a dialog that covers it.",
  ask_user:
    "Ask the human for information only they have (username, password, one-time code, a choice). Shows a form in the chat and waits. Secret and OTP answers come back as placeholders.",
  handoff: "Ask the human to do something themselves in the live browser view (e.g. a step you must not do), then wait until they say done.",
  request_approval: "Ask the human to approve a payment BEFORE clicking its button. Hard spending limits apply. Blocks until they answer.",
  save_login: "Save the browser's current login to the user's profile, right after a successful log in or registration.",
  fill_from_wallet:
    "Type a value from the user's Wallet into a field (target = its id from Elements, like I8, or a listed selector): their saved login for this site (email/username, password, mfa) or their card (card_number, card_holder_name, card_expiration MM/YY, card_exp_month, card_exp_year, card_cvv). You never see the value. Prefer this over ask_user when the Wallet has it.",
  finish: "End the run with an honest summary. success=true only if the page confirms the task is done.",
};

export type Decision = { tool: string; input: Record<string, unknown> };
export type Turn = { decision: Decision; result: unknown };
export type BrainContext = {
  task: string;
  lessons: string[];
  /** Playbooks for this kind of task (skills/<name>/SKILL.md), loaded into the system prompt. */
  skills: Skill[];
  turns: Turn[];
  page?: PageState;
  siteError?: string;
  /** What the human wrote in the chat since the last step. */
  notes: string[];
  /** What the agent worked out the last time it stopped making progress. */
  reflection?: string;
  step: number;
  maxSteps: number;
};
export interface Brain {
  decide(ctx: BrainContext): Promise<Decision>;
  /** No progress: stop acting, look back over the run, and say what's in the way and what to do differently. */
  reflect?(ctx: BrainContext, why: string): Promise<{ diagnosis: string; plan: string }>;
}

export type LoopOptions = {
  runId: string;
  task: string;
  browser: Browser;
  brain: Brain;
  signal?: AbortSignal;
  lessons?: string[];
  /** Skills for this run. Unset = picked from the task text (and the purchase) by skillsFor. */
  skills?: Skill[];
  /** Hosts goto may open, e.g. ["parabank.parasoft.com"]. Empty = any. */
  allowedHosts?: string[];
  /** URLs goto must never open, even on an allowed host (e.g. the gym's "phone" where OTPs arrive). */
  blockedUrls?: RegExp[];
  maxSteps?: number;
  /** How many times to hand a CAPTCHA to the human before giving up. */
  maxHandoffs?: number;
  waits?: { pollMs?: number; answerTimeoutMs?: number; approvalWaitMs?: number; commitSettleMs?: number; verifyRetryMs?: number };
  onLoginSaved?: () => void;
  /** The user's Wallet for this run. Unset = fill_from_wallet is refused. */
  wallet?: {
    /** Hosts the Wallet has a saved login for. */
    loginHosts: string[];
    /** A payment method and a per-purchase limit are set: card fields may be filled. */
    canPay: boolean;
    fill(target: string, field: WalletField): Promise<{ success: boolean; message?: string }>;
  };
  /** The purchase this run pays for: its limit and invoice bind every payment approval. */
  purchase?: { id: string; limitUsd?: number; invoiceId?: string };
};
export type LoopResult = { outcome: "finished" | "stopped" | "max_steps" | "error"; finished?: { success: boolean; summary: string }; error?: string; steps: number; thanksBeforePay?: boolean };

const FORCE_SECRET = /(pass(word|code|phrase)?|\bpin\b|secret|cvv|cvc)/i;
const FORCE_OTP = /(otp|one[- ]?time|verification code|security code|2fa|mfa|sms code|auth(entication)? code)/i;

/** The model may forget to mark a password as secret. We don't rely on it remembering. */
export function hardenAsk(input: AskInput): AskInput {
  return {
    ...input,
    fields: input.fields.map((f) => {
      if (f.kind === "secret" || f.kind === "otp" || f.kind === "choice") return f;
      const text = `${f.name} ${f.label}`;
      if (FORCE_OTP.test(text)) return { ...f, kind: "otp" as const };
      if (FORCE_SECRET.test(text)) return { ...f, kind: "secret" as const };
      return f;
    }),
  };
}

const hostAllowed = (url: string, hosts: string[]) => {
  if (!hosts.length) return true;
  try {
    const h = new URL(url).hostname.toLowerCase();
    return hosts.some((a) => h === a.toLowerCase() || h.endsWith(`.${a.toLowerCase()}`));
  } catch {
    return false;
  }
};

function setStatus(runId: string, status: "running" | "waiting_approval" | "waiting_input") {
  update((db) => {
    const r = db.runs.find((x) => x.id === runId);
    if (r && !["succeeded", "failed"].includes(r.status)) r.status = status;
  });
}

export async function runReactLoop(o: LoopOptions): Promise<LoopResult> {
  const { runId, browser, brain } = o;
  const maxSteps = o.maxSteps ?? 40;
  const pollMs = o.waits?.pollMs ?? 500;
  const turns: Turn[] = [];
  const seenNotes = new Set<string>();
  let page: PageState | undefined;
  let stale = true;
  let handoffs = 0;
  const reportedErrors = new Set<string>();
  let step = 0;
  // Progress is a page (with what was typed into it) that this run hasn't seen before. `idle` counts steps
  // since the last one, `tries` how often an action on a page brought nothing new. Going to another page and
  // back doesn't reset it: that's how a loop over several pages looks.
  const seenPages = new Set<string>();
  const firstProblems = new Map<string, Set<string>>();
  const tries = new Map<string, number>();
  let idle = 0;
  let before: { url: string; print: string } | undefined;
  let siteErrors = 0;
  let reflection: string | undefined;
  let reflections = 0;
  const hints: string[] = [];
  // Once a card is typed into the page, screenshots could show it: stop sending them to the model.
  let cardOnPage = false;
  // What this run typed, by field label (Notte renumbers ids when a form changes). Fields in a frame never
  // show their value, so without this the model sees an empty form and types everything again.
  const typed = new Map<string, { target: string; label: string; url: string; shown: string; field?: WalletField }>();
  let consumedAt = 0;
  // Payment clicks the page didn't react to at all: no confirmation, and no error to fix.
  let deadCommits = 0;
  // The page already read like a confirmation before anything was paid, so that wording proves nothing.
  let thanksBeforePay = false;
  const bare = (line: string) => line.replace(/ \| (you typed: .*|filled from Wallet: .*|not filled by you)$/, "");
  const labelIn = (p: PageState | undefined, target: string) =>
    p?.elements?.find((l) => l.startsWith(`${target} |`))?.split(" | ")[2] ?? p?.fields.find((f) => f.selector === target)?.label ?? "";
  const keyOf = (target: string) => `${page?.url} ${labelIn(page, target).trim() || target}`;
  function remember(target: string, shown: string, field?: WalletField) {
    if (!page) return;
    typed.set(keyOf(target), { target, label: labelIn(page, target).trim(), url: page.url, shown, field });
    const f = page.fields.find((x) => x.selector === target);
    if (f) f.value = shown;
    markTyped(page);
  }
  /** Write what was typed, or that nothing was, next to each field of the page the model sees. */
  function markTyped(p: PageState) {
    p.elements = p.elements?.map((l) => (/^I\d+ \|/.test(l) && bare(l) === l ? `${l} | not filled by you` : l));
    for (const t of typed.values()) {
      if (t.url !== p.url) continue;
      const f = p.fields.find((x) => x.selector === t.target);
      if (f && t.field) f.value = `${MASK} (filled from Wallet: ${t.field})`;
      const same = (l: string) => /^[A-Z]{1,2}\d+ \|/.test(l) && (bare(l).split(" | ")[2] ?? "").trim().toLowerCase() === t.label.toLowerCase();
      const lines = p.elements ?? [];
      const exact = lines.findIndex((l) => l.startsWith(`${t.target} |`) && same(l));
      const i = exact >= 0 ? exact : t.label ? lines.findIndex((l) => l.startsWith("I") && same(l)) : -1;
      if (i >= 0) lines[i] = `${bare(lines[i])} | ${t.field ? `filled from Wallet: ${t.field}` : `you typed: ${t.shown}`}`;
    }
  }
  /** Card fields a Pay click still needs, when this page has a card typed into it. */
  function missingCardFields(): WalletField[] {
    const have = new Set([...typed.values()].filter((t) => t.url === page?.url).map((t) => t.field));
    if (![...have].some((f) => f && isCardField(f))) return [];
    const missing: WalletField[] = [];
    if (!have.has("card_number")) missing.push("card_number");
    if (!have.has("card_expiration") && !(have.has("card_exp_month") && have.has("card_exp_year"))) missing.push("card_expiration");
    if (!have.has("card_cvv")) missing.push("card_cvv");
    return missing;
  }
  const skills = o.skills ?? skillsFor(o.task, { purchase: Boolean(o.purchase) });
  if (skills.length) updateCurrentSpan({ metadata: { skills: skills.map((s) => s.name) } });

  const checkStop = () => {
    if (o.signal?.aborted || isStopRequested(runId)) throw new StopError();
  };
  const log = (tool: string, input: unknown, output: unknown) => {
    const blocked = typeof output === "object" && output !== null && "blocked" in output;
    update((db) => {
      db.runs.find((r) => r.id === runId)?.steps.push({ at: now(), tool, input: redact(runId, input), output: redact(runId, output), ...(blocked ? { blocked } : {}) });
    });
  };

  /** Hand the browser to the human and wait for "I'm done". "Stop the run" stops it. */
  async function handOff(title: string, text: string): Promise<"done" | "timeout"> {
    const ev = postEvent({ runId, role: "agent", kind: "handoff", text: title, ui: handoffSurface(`handoff_${Date.now()}`, title, text) });
    updateCurrentSpan({ metadata: { human: "handoff", title } });
    setStatus(runId, "waiting_input");
    try {
      const a = await waitForAnswer(runId, ev.id, { signal: o.signal, pollMs, timeoutMs: o.waits?.answerTimeoutMs });
      if (a.action === "cancel") {
        await requestStop(runId, "chat");
        throw new StopError();
      }
      return a.action === "done" ? "done" : "timeout";
    } finally {
      setStatus(runId, "running");
    }
  }

  /** Look at the page. A CAPTCHA goes straight to the human; the model never sees it as something to solve. */
  async function observeNow(): Promise<PageState> {
    for (;;) {
      checkStop();
      const raw = await browser.observe();
      const p = redact(runId, raw);
      // Selectors are the page's own ids and names: masking a short secret inside one ("#customer.username"
      // with the secret "user") breaks the selector, and the model then can't use it.
      p.fields.forEach((f, i) => {
        if (raw.fields[i]) f.selector = raw.fields[i].selector;
      });
      if (cardOnPage) delete p.screenshot;
      markTyped(p);
      const captcha = detectCaptcha(p);
      if (!captcha) {
        page = p;
        stale = false;
        if (!firstProblems.has(p.url)) firstProblems.set(p.url, new Set(pageProblems(p.text)));
        const err = detectSiteError(p);
        if (err && !reportedErrors.has(p.url)) {
          reportedErrors.add(p.url);
          postEvent({ runId, role: "agent", kind: "text", text: `The site shows an error page ("${err}") at ${p.url}. That's the site's own server, not this app. I'll try once more, then tell you.` });
        }
        return p;
      }
      if (++handoffs > (o.maxHandoffs ?? 5)) throw new Error("The page still shows a CAPTCHA after several hand-offs.");
      log("captcha_detected", { url: p.url }, { reason: captcha });
      const r = await traced({ name: "human.captcha_handoff", type: "span", metadata: { url: p.url, reason: captcha } }, () => handOff(
        "Please solve the CAPTCHA",
        `The site is asking to verify a human (${captcha}). I don't solve CAPTCHAs. Please solve it in the live view, then tap “I'm done” and I'll carry on.`,
      ));
      if (r === "timeout") throw new Error("Nobody solved the CAPTCHA in time.");
    }
  }

  /** A fill or select aimed at a field that isn't there: say so at once, and name the fields that are. */
  async function missingField(target: string) {
    if ((await browser.labelFor(target)) !== undefined) return undefined;
    const listed = (page?.fields ?? []).filter((f) => f.kind !== "button" && !(page?.elements?.length && f.selector.startsWith("body > "))).map((f) => f.selector);
    // Fields inside a frame (a card form) have no selector, only an id.
    const ids = (page?.elements ?? []).filter((l) => /^I\d+ \|/.test(l)).map((l) => `${l.split(" | ")[0]} (${(bare(l).split(" | ")[2] ?? "").slice(0, 40)})`);
    const last = (s: string) => s.replace(/\\/g, "").split(/[.#[\]="' ]+/).filter(Boolean).pop()?.toLowerCase() ?? "";
    const key = last(target);
    const near = key ? listed.filter((s) => last(s) === key || s.replace(/\\/g, "").toLowerCase().includes(key)) : [];
    return {
      blocked: true,
      message: `No field matches "${target}".${near.length ? ` Did you mean ${near.slice(0, 3).join(" or ")}?` : ""} Fields on this page: ${[...ids, ...listed].slice(0, 40).join(", ") || "none"}.`,
    };
  }

  async function gateClick(target: string) {
    const label = await browser.labelFor(target);
    if (label === undefined) return { blocked: true, message: `No element matches "${target}". Use a selector exactly as listed in the latest observation.` };
    if (!isSensitiveLabel(label)) return undefined;
    // A Pay click with half a card fails on the page but would still use up the approval.
    const missing = missingCardFields();
    if (missing.length)
      return { blocked: true, message: `The card isn't complete yet. Fill ${missing.join(" and ")} with fill_from_wallet first, then click "${label}".` };
    const approval = read().approvals.find((a) => a.runId === runId && a.status === "approved" && !a.used);
    if (!approval) {
      const usedBefore = read().approvals.some((a) => a.runId === runId && a.status === "approved" && a.used);
      return {
        blocked: true,
        message: usedBefore
          ? `Your approval was used by an earlier payment click, which didn't complete the payment. Call request_approval again (the page's current total), then click "${label}".`
          : `"${label}" commits a payment or an irreversible change. Call request_approval first, then click it again.`,
      };
    }
    // The approval is for one payee and one amount. If the page changed since, it doesn't cover this click.
    const text = await browser.pageText();
    // The form being submitted must hold the approved amount, payee and (pinned) account, not just show them somewhere.
    const { fields, overlay } = await browser.observe();
    // A click on a covered button doesn't land but would use up the approval.
    if (overlay && !overlay.buttons.includes(label.trim())) {
      stale = true;
      return { blocked: true, message: `A dialog lies over the page ("${overlay.text.slice(0, 80)}"), so a click on "${label}" wouldn't reach it. Close the dialog first (its own close button, or press_key Escape). Your approval is still good.` };
    }
    // That look may have renumbered the elements: the id must still be the button the approval is for.
    if ((await browser.labelFor(target)) !== label) {
      stale = true;
      return { blocked: true, message: `The page changed and ${target} is no longer "${label}". Look at the page again and click the right one. Your approval is still good.` };
    }
    const mismatch =
      formMismatch(fields, approval, getLimits()) ?? pageMismatch(text, approval.payee, approval.amountUsd) ?? accountMismatch(text, approval.payee, config.trust.allowedPayees);
    if (mismatch) {
      stale = true;
      return {
        blocked: true,
        message: `The page no longer matches what was approved ($${approval.amountUsd.toFixed(2)} to ${approval.payee}): ${mismatch} If the total changed (tax, shipping), call request_approval again with the total the page shows now, then click "${label}".`,
      };
    }
    thanksBeforePay = pageConfirms(text, []);
    if (!consumeApproval(runId)) return { blocked: true, message: "The approval was already used." };
    consumedAt = Date.now();
    return undefined;
  }

  async function act(d: Decision): Promise<unknown> {
    const name = d.tool as ToolName;
    const schema = toolSchemas[name];
    if (!schema) return { error: `Unknown tool "${d.tool}". Use one of: ${Object.keys(toolSchemas).join(", ")}.` };
    const parsed = schema.safeParse(d.input);
    if (!parsed.success) return { error: `Bad input for ${name}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` };
    const input = parsed.data as Record<string, unknown>;

    switch (name) {
      case "observe": {
        const p = await observeNow();
        const problems = newProblems(p.text);
        return { url: p.url, title: p.title, ...(problems.length ? { problems } : {}) };
      }
      case "goto": {
        const url = input.url as string;
        if (!hostAllowed(url, o.allowedHosts ?? [])) return { blocked: true, message: `Only ${o.allowedHosts!.join(", ")} is allowed in this chore.` };
        if (o.blockedUrls?.some((r) => r.test(url))) return { blocked: true, message: "That page is the human's, not yours. Ask them with ask_user instead." };
        stale = true;
        return await browser.goto(url);
      }
      case "fill": {
        const { target, value } = input as { target: string; value: string };
        const missing = await missingField(target);
        if (missing) return missing;
        const label = (await browser.labelFor(target).catch(() => undefined)) ?? "";
        if (CARD_LABEL.test(label)) return await cardFromWallet(target, label);
        if (isPasswordField(await browser.inputTypeFor(target)) && !hasPlaceholder(value))
          return { blocked: true, message: "Passwords only come from the human. Call ask_user with a secret field and fill the placeholder it returns." };
        return redact(runId, await browser.fill(target, resolveSecrets(runId, value)));
      }
      case "select": {
        const { target, option } = input as { target: string; option: string };
        const label = (await browser.labelFor(target).catch(() => undefined)) ?? "";
        if (CARD_LABEL.test(label)) return await cardFromWallet(target, label);
        return (await missingField(target)) ?? (await browser.select(target, option));
      }
      case "click": {
        const target = input.target as string;
        const clickStarted = Date.now() - 1;
        const blocked = await gateClick(target);
        if (blocked) return blocked;
        stale = true;
        const committed = consumedAt > clickStarted;
        const r = await browser.click(target);
        // Payments take a few seconds to confirm. Looking right away shows the form still "processing",
        // and the model gives up or calls it done too early.
        if (committed && r.success) {
          await sleep(o.waits?.commitSettleMs ?? 6000, o.signal);
          // Say what the page shows now: a confirmation, or the errors that stopped the payment.
          const text = await Promise.resolve(browser.pageText()).catch(() => "");
          const amounts = read().approvals.filter((a) => a.runId === runId && a.used).map((a) => a.amountUsd);
          const problems = newProblems(text);
          const paid = !thanksBeforePay && pageConfirms(text, amounts);
          if (!paid && !problems.length) deadCommits++;
          r.message = paid
            ? `${r.message ?? "Clicked."} The page confirms the payment. Finish with success and quote the confirmation.`
            : deadCommits >= 2
              ? `${r.message ?? "Clicked."} That's ${deadCommits} payment clicks the site didn't react to: no confirmation and no error. Unless a field is still "not filled by you" and needed, the site isn't taking this payment. Don't ask the human to approve it again: finish with success=false and say exactly that.`
              : `${r.message ?? "Clicked."} The page doesn't confirm a payment yet.${problems.length ? ` It shows: ${problems.join(" | ")}. Fix these, then request_approval again and click again.` : " Observe once; if it still shows the form, find what's missing."}`;
        }
        return r;
      }
      case "press_key":
        if (!browser.pressKey) return { success: false, message: "This browser can't press keys." };
        stale = true;
        return await browser.pressKey(input.key as string);
      case "ask_user": {
        const { note: _n, ...ask } = input as unknown as AskInput & { note?: string };
        const surface = askToSurface(`ask_${Date.now()}`, hardenAsk(ask));
        const ev = postEvent({ runId, role: "agent", kind: "ask", text: surface.title, ui: surface });
        updateCurrentSpan({ metadata: { human: "ask", title: surface.title, fields: surface.components.flatMap((c) => ("kind" in c ? [`${c.name}:${c.kind}`] : [])) } });
        setStatus(runId, "waiting_input");
        try {
          const a = await waitForAnswer(runId, ev.id, { signal: o.signal, pollMs, timeoutMs: o.waits?.answerTimeoutMs });
          updateCurrentSpan({ metadata: { human: "ask", answer: a.action } });
          if (a.action === "submit") return { answered: true, values: a.values };
          return { answered: false, reason: a.action === "timeout" ? "No answer in time." : "The human chose not to answer." };
        } finally {
          setStatus(runId, "running");
        }
      }
      case "handoff": {
        const { title, reason } = input as { title: string; reason: string };
        const r = await handOff(title, reason);
        stale = true;
        return { done: r === "done" };
      }
      case "request_approval": {
        const req = input as { action: string; payee: string; amountUsd: number; reason: string };
        const text = await browser.pageText();
        const mismatch = pageMismatch(text, req.payee, req.amountUsd) ?? accountMismatch(text, req.payee, config.trust.allowedPayees);
        if (mismatch) {
          // Filling a form can change the page (tax after the ZIP): the model is asking from an old look at it.
          stale = true;
          return { approved: false, status: "denied", reason: `${mismatch} The page may have changed since you last looked (a new total, say). Read it again below, then ask with what it shows, or fix the form.` };
        }
        // Already approved and not used yet: the human shouldn't have to say yes twice to the same payment.
        if (read().approvals.some((a) => a.runId === runId && a.status === "approved" && !a.used && a.amountUsd === req.amountUsd && a.payee === req.payee))
          return { approved: true, status: "approved", repeat: true, reason: "You already have this approval and haven't used it. Click the payment button." };
        const before = new Set(read().approvals.map((a) => a.id));
        setStatus(runId, "waiting_approval");
        try {
          // requestApproval stores the approval synchronously, before its first await, so the card can show at once.
          const pending = requestApproval(
            {
              runId,
              action: req.action,
              payee: req.payee,
              amountUsd: req.amountUsd,
              reason: req.reason,
              ...(o.purchase ? { purchaseId: o.purchase.id, limitUsd: o.purchase.limitUsd, ...(o.purchase.invoiceId ? { invoiceId: o.purchase.invoiceId } : {}) } : {}),
            },
            { waitMs: o.waits?.approvalWaitMs ?? config.trust.approvalTimeoutSec * 1000, pollMs },
          );
          const created = read().approvals.find((a) => a.runId === runId && !before.has(a.id));
          if (created?.status === "pending")
            postEvent({ runId, role: "agent", kind: "approval", text: `Approve $${req.amountUsd.toFixed(2)} to ${req.payee}?`, approvalId: created.id });
          const a = await pending;
          updateCurrentSpan({ metadata: { human: "approval", approvalId: created?.id, status: a.status, decidedBy: a.decidedBy, payee: req.payee, amountUsd: req.amountUsd } });
          checkStop();
          if (a.status !== "approved") postEvent({ runId, role: "system", kind: "status", text: `Payment not approved (${a.status}${a.decidedBy ? `: ${a.decidedBy}` : ""}).` });
          return { approved: a.status === "approved", status: a.status, reason: a.decidedBy };
        } finally {
          setStatus(runId, "running");
        }
      }
      case "save_login": {
        if (!browser.saveLogin) return { success: false, message: "This browser can't save logins." };
        await browser.saveLogin();
        o.onLoginSaved?.();
        postEvent({ runId, role: "system", kind: "status", text: "Login saved to your browser profile. Next runs start signed in." });
        return { success: true };
      }
      case "fill_from_wallet": {
        const { target, field } = input as { target: string; field: WalletField };
        return await fillFromWallet(target, field);
      }
      case "finish":
        return { ok: true };
    }
  }

  /** The model typed into a card field: type the Wallet's value instead (it never has the real one). */
  async function cardFromWallet(target: string, label: string) {
    const field = cardFieldFor(label);
    if (!field || !o.wallet?.canPay) return { blocked: true, message: CARD_BLOCK };
    const r = (await fillFromWallet(target, field)) as { success?: boolean; message?: string };
    return { ...r, message: `That's a card field, so I typed ${field} from the Wallet instead of your value. ${r.message ?? ""}`.trim() };
  }

  async function fillFromWallet(target: string, field: WalletField): Promise<unknown> {
    if (!o.wallet) return { blocked: true, message: "This run has no Wallet. Ask the human with ask_user instead." };
    if (isCardField(field)) {
      if (!o.wallet.canPay) return { blocked: true, message: "No payment method and limit are set for this run, so the card stays in the Wallet." };
    } else {
      const host = (() => {
        try {
          return new URL(page?.url ?? "").hostname.toLowerCase();
        } catch {
          return "";
        }
      })();
      const ok = o.wallet.loginHosts.some((h) => host === h || host.endsWith(`.${h}`));
      if (!ok) return { blocked: true, message: `The Wallet has no login for ${host || "this site"}. Ask the human with ask_user instead.` };
    }
    // Notte renumbers elements when the form changes: an id from an older look can now be the phone
    // or email box. A card value only goes into a field labelled as that card field.
    if (isCardField(field) && field !== "card_holder_name") {
      const label = (await browser.labelFor(target).catch(() => undefined)) ?? "";
      const is = cardFieldFor(label);
      const part = (f: WalletField) => f.replace(/_exp.*/, "_exp");
      if (is ? part(is) !== part(field) : NOT_CARD.test(label)) {
        stale = true;
        return { blocked: true, message: `${target} is "${label.slice(0, 50)}", not the field for ${field}. Ids change when the form changes: use the one the page lists now.` };
      }
    }
    const missing = await missingField(target);
    if (missing) return missing;
    const r = await o.wallet.fill(target, field);
    if (r.success) {
      remember(target, MASK, field);
      if (isCardField(field)) {
        cardOnPage = true;
        // Card forms unfold as they fill (the CVC box appears after the number), which renumbers the ids.
        stale = true;
      }
    }
    return redact(runId, r);
  }

  /** Error lines that weren't already on the page when it was first seen (help text, a table of test cards). */
  const newProblems = (text: string) => pageProblems(text).filter((l) => !firstProblems.get(page?.url ?? "")?.has(l));
  const context = (notes: string[]): BrainContext => ({
    task: o.task, lessons: o.lessons ?? [], skills, turns, page, siteError: page ? detectSiteError(page) : undefined, notes, reflection, step, maxSteps,
  });

  /** Did the last action get anywhere? Judged by the page, not by what the tool says. Returns why not, once it's time to stop. */
  function noProgress(): string | undefined {
    const url = page?.url ?? "";
    const print = JSON.stringify([url, page?.text, page?.fields.map((f) => f.value), page?.elements, page?.overlay]);
    const fresh = !seenPages.has(print);
    const same = before?.print === print;
    const from = before?.url ?? url;
    before = { url, print };
    seenPages.add(print);
    const last = turns.at(-1);
    if (!last) return undefined;
    const { tool, input } = last.decision;
    const r = last.result as { success?: boolean; blocked?: boolean; error?: string; message?: string; repeat?: boolean } | undefined;
    if (tool === "click" && r?.success && same) r.message = `${r.message ?? "Clicked."} Nothing in the page's text or elements changed after this click.`;
    if (tool === "observe" && r && same) r.message = "Nothing changed since your last look. Looking again won't help: act on what's here.";
    // The site's own error page, again: trying once more was fair, going on isn't.
    const err = page && !same && ["click", "goto"].includes(tool) ? detectSiteError(page) : undefined;
    if (err && ++siteErrors >= 2)
      return `the site answered with its own error page ${siteErrors} times ("${err}"). Its server is failing, and repeating the same steps won't fix that. Unless the task can be done another way, finish with success=false and tell the human.`;
    // Waiting on the human is neither progress nor a wasted step.
    if (["ask_user", "handoff", "request_approval", "save_login"].includes(tool) && !r?.repeat) return undefined;
    const failed = Boolean(r && (r.blocked || r.error || r.success === false));
    if (fresh && !failed) {
      idle = 0;
      return undefined;
    }
    idle++;
    const what = `${tool} ${String(input.target ?? input.url ?? input.key ?? "")}`.trim();
    const key = `${what} @ ${from}`;
    const n = tool === "observe" ? 0 : (tries.get(key) ?? 0) + 1;
    if (n) tries.set(key, n);
    if (n < 3 && idle < 5) return undefined;
    const reason = failed ? ` The last result: ${String(r?.message ?? r?.error ?? "failed").slice(0, 200)}` : "";
    return n >= 3 ? `"${what}" ${n} times on this page brought nothing new.${reason}` : `the last ${idle} steps changed nothing on the page.${reason}`;
  }

  /** First the agent thinks again, in the chat where the human can read it. Only if that didn't help twice, ask them. */
  async function getUnstuck(why: string) {
    idle = 0;
    tries.clear();
    const thought = await traced({ name: "react.reflect", type: "span", metadata: { step, why } }, async () => brain.reflect?.(context([]), why)).catch(() => undefined);
    reflection = redact(runId, thought ? `${thought.diagnosis} ${thought.plan}` : `No progress: ${why} Don't do the same again: try a different element or way.`);
    log("reflect", { why }, thought ?? { plan: reflection });
    if (++reflections <= 2) {
      if (thought) postEvent({ runId, role: "agent", kind: "text", text: reflection });
      return;
    }
    const surface = askToSurface(`stuck_${Date.now()}`, {
      title: "I'm stuck",
      reason: `${thought ? reflection : `I keep trying, but ${why}`} What should I do?`.slice(-300),
      fields: [{ name: "hint", label: "Tell me what to try", kind: "text", optional: true }],
      submitLabel: "Carry on",
    });
    surface.actions = [{ id: "submit", label: "Carry on" }, { id: "cancel", label: "Stop the run" }];
    const ev = postEvent({ runId, role: "agent", kind: "ask", text: surface.title, ui: surface });
    setStatus(runId, "waiting_input");
    const a = await waitForAnswer(runId, ev.id, { signal: o.signal, pollMs, timeoutMs: o.waits?.answerTimeoutMs }).finally(() => setStatus(runId, "running"));
    if (a.action === "cancel") {
      await requestStop(runId, "chat");
      throw new StopError();
    }
    if (a.action === "timeout") throw new Error(`Stuck: ${reflection}`);
    if (a.action === "submit" && a.values.hint) hints.push(a.values.hint);
  }

  try {
    for (step = 1; step <= maxSteps; step++) {
      checkStop();
      if (stale || !page) await observeNow();
      const why = noProgress();
      if (why) await getUnstuck(why);
      const notes = [...hints.splice(0), ...userNotesSince(runId, seenNotes).map((n) => n.text)];
      const decision = await traced({ name: "react.reason", type: "span", metadata: { step, url: page?.url } }, () => brain.decide(context(notes)));
      checkStop();
      const n = typeof decision.input?.note === "string" ? decision.input.note.trim() : "";
      if (n) postEvent({ runId, role: "agent", kind: "text", text: n });

      let result: unknown;
      // One tool span per action. Input is what the model sent (placeholders, never secrets); output is redacted.
      result = await traced({ name: `tool.${decision.tool}`, type: "tool", metadata: { step } }, async (_input: unknown) => {
        try {
          return redact(runId, await act(decision));
        } catch (e) {
          if (e instanceof StopError) throw e;
          return redact(runId, { error: e instanceof Error ? e.message : String(e) });
        }
      }, redact(runId, decision.input));
      log(decision.tool, decision.input, result);
      turns.push({ decision, result });

      // A fill doesn't trigger a new observation: show the value in the page the model already has.
      const r = result as { success?: boolean } | undefined;
      if ((decision.tool === "fill" || decision.tool === "select") && r?.success) {
        const { target, value = "", option } = decision.input as { target: string; value?: string; option?: string };
        // A card field took the Wallet's value instead of the model's, and is already noted as such.
        if (!typed.get(keyOf(target))?.field) remember(target, option ? `selected: ${option}` : hasPlaceholder(value) ? MASK : value.slice(0, 60));
      }

      if (decision.tool === "finish" && !(result as { error?: string })?.error) {
        const f = toolSchemas.finish.parse(decision.input);
        return { outcome: "finished", finished: { success: f.success, summary: f.summary }, steps: step, thanksBeforePay };
      }
    }
    return { outcome: "max_steps", steps: maxSteps, ...(reflection ? { error: `Ran out of steps. ${reflection}` } : {}) };
  } catch (e) {
    if (e instanceof StopError || isStopRequested(runId)) {
      await traced({ name: "human.stop", type: "span", metadata: { step } }, async () => undefined);
      return { outcome: "stopped", steps: step };
    }
    return { outcome: "error", error: redact(runId, e instanceof Error ? e.message : String(e)), steps: step };
  }
}
