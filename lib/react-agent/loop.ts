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
export const isCardField = (f: WalletField) => f.startsWith("card_");

const note = z.string().max(200).optional().describe("One short sentence for the human: what you're doing and why.");

/** Tool inputs. The LLM brain turns these into tool definitions; the loop validates every call with them. */
export const toolSchemas = {
  observe: z.object({ note }),
  goto: z.object({ url: z.string().url(), note }),
  fill: z.object({ target: z.string().min(1), value: z.string(), note }),
  select: z.object({ target: z.string().min(1), option: z.string(), note }),
  click: z.object({ target: z.string().min(1), note }),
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
  fill: "Type into an input. target = selector from the latest observation. For passwords and codes, use the {{secret:...}} placeholder ask_user gave you.",
  select: "Pick a dropdown option by its visible text.",
  click: "Click an element. Pay/Send/Submit buttons need an approved request_approval first.",
  ask_user:
    "Ask the human for information only they have (username, password, one-time code, a choice). Shows a form in the chat and waits. Secret and OTP answers come back as placeholders.",
  handoff: "Ask the human to do something themselves in the live browser view (e.g. a step you must not do), then wait until they say done.",
  request_approval: "Ask the human to approve a payment BEFORE clicking its button. Hard spending limits apply. Blocks until they answer.",
  save_login: "Save the browser's current login to the user's profile, right after a successful log in or registration.",
  fill_from_wallet:
    "Type a value from the user's Wallet into a field: their saved login for this site (email/username, password, mfa) or their card (card_number, card_holder_name, card_expiration MM/YY, card_exp_month, card_exp_year, card_cvv). You never see the value. Prefer this over ask_user when the Wallet has it.",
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
  notes: string[];
  step: number;
  maxSteps: number;
};
export interface Brain {
  decide(ctx: BrainContext): Promise<Decision>;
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
  waits?: { pollMs?: number; answerTimeoutMs?: number; approvalWaitMs?: number };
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
export type LoopResult = { outcome: "finished" | "stopped" | "max_steps" | "error"; finished?: { success: boolean; summary: string }; error?: string; steps: number };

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
  let failKey = "";
  let failStreak = 0;
  const hints: string[] = [];
  // Once a card is typed into the page, screenshots could show it: stop sending them to the model.
  let cardOnPage = false;
  // What this run typed from the Wallet, per page. The model never sees those values (card fields are
  // blanked, iframe fields show no value, no screenshot), so without this it types them again and again.
  const walletFilled = new Map<string, { field: WalletField; url: string }>();
  const filledHere = (url = page?.url ?? "") => [...walletFilled].filter(([, w]) => w.url === url);
  function markWalletFilled(p: PageState) {
    const here = filledHere(p.url);
    if (!here.length) return;
    for (const [target, w] of here) {
      const f = p.fields.find((x) => x.selector === target);
      if (f) f.value = `${MASK} (filled from Wallet: ${w.field})`;
      p.elements = p.elements?.map((line) => (line.startsWith(`${target} |`) && !line.includes("filled from Wallet") ? `${line} | filled from Wallet: ${w.field}` : line));
    }
    const list = here.map(([target, w]) => `${w.field} in ${target}`).join(", ");
    p.text = `[Already filled from the Wallet on this page: ${list}. You can't see these values (they look empty or show ${MASK}), but they are in the page. Don't fill them again.]\n\n${p.text.replace(/^\[Already filled from the Wallet[^\]]*\]\n\n/, "")}`;
  }
  /** Card fields a Pay click still needs, when this page has a card typed into it. */
  function missingCardFields(): WalletField[] {
    const have = new Set(filledHere().map(([, w]) => w.field));
    if (![...have].some((f) => isCardField(f))) return [];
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
      const p = redact(runId, await browser.observe());
      if (cardOnPage) delete p.screenshot;
      markWalletFilled(p);
      const captcha = detectCaptcha(p);
      if (!captcha) {
        page = p;
        stale = false;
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
    const listed = (page?.fields ?? []).filter((f) => f.kind !== "button").map((f) => f.selector);
    const last = (s: string) => s.replace(/\\/g, "").split(/[.#[\]="' ]+/).filter(Boolean).pop()?.toLowerCase() ?? "";
    const key = last(target);
    const near = key ? listed.filter((s) => last(s) === key || s.replace(/\\/g, "").toLowerCase().includes(key)) : [];
    return {
      blocked: true,
      message: `No field matches "${target}".${near.length ? ` Did you mean ${near.slice(0, 3).join(" or ")}?` : ""} Fields on this page: ${listed.slice(0, 30).join(", ") || "none"}.`,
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
    if (!approval)
      return { blocked: true, message: `"${label}" commits a payment or an irreversible change. Call request_approval first, then click it again.` };
    // The approval is for one payee and one amount. If the page changed since, it doesn't cover this click.
    const text = await browser.pageText();
    // The form being submitted must hold the approved amount, payee and (pinned) account, not just show them somewhere.
    const { fields } = await browser.observe();
    const mismatch =
      formMismatch(fields, approval, getLimits()) ?? pageMismatch(text, approval.payee, approval.amountUsd) ?? accountMismatch(text, approval.payee, config.trust.allowedPayees);
    if (mismatch) return { blocked: true, message: `The page no longer matches what was approved ($${approval.amountUsd.toFixed(2)} to ${approval.payee}): ${mismatch}` };
    if (!consumeApproval(runId)) return { blocked: true, message: "The approval was already used." };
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
        return { url: p.url, title: p.title };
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
        if (CARD_LABEL.test((await browser.labelFor(target).catch(() => undefined)) ?? ""))
          return { blocked: true, message: CARD_BLOCK };
        if (isPasswordField(await browser.inputTypeFor(target)) && !hasPlaceholder(value))
          return { blocked: true, message: "Passwords only come from the human. Call ask_user with a secret field and fill the placeholder it returns." };
        return redact(runId, await browser.fill(target, resolveSecrets(runId, value)));
      }
      case "select": {
        const { target, option } = input as { target: string; option: string };
        if (CARD_LABEL.test((await browser.labelFor(target).catch(() => undefined)) ?? ""))
          return { blocked: true, message: CARD_BLOCK };
        return (await missingField(target)) ?? (await browser.select(target, option));
      }
      case "click": {
        const target = input.target as string;
        const blocked = await gateClick(target);
        if (blocked) return blocked;
        stale = true;
        return await browser.click(target);
      }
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
        if (mismatch) return { approved: false, status: "denied", reason: `${mismatch} Fix the form first.` };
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
        const done = walletFilled.get(target);
        if (done && done.field === field && done.url === (page?.url ?? ""))
          return { success: true, message: `${field} is already in ${target} (filled from the Wallet earlier). You can't see it, but it's there. Go on to the next empty field.` };
        const r = await o.wallet.fill(target, field);
        if (r.success) {
          if (isCardField(field)) cardOnPage = true;
          walletFilled.set(target, { field, url: page?.url ?? "" });
          if (page) markWalletFilled(page);
        }
        return redact(runId, r);
      }
      case "finish":
        return { ok: true };
    }
  }

  try {
    for (step = 1; step <= maxSteps; step++) {
      checkStop();
      if (stale || !page) await observeNow();
      const notes = [...hints.splice(0), ...userNotesSince(runId, seenNotes).map((n) => n.text)];
      const siteError = page ? detectSiteError(page) : undefined;
      const decision = await traced(
        { name: "react.reason", type: "span", metadata: { step, url: page?.url } },
        () => brain.decide({ task: o.task, lessons: o.lessons ?? [], skills, turns, page, siteError, notes, step, maxSteps }),
      );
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

      // A fill doesn't trigger a new observation, so keep the field's value current in the page the
      // model sees. Otherwise it reads the old, empty field and fills it again and again.
      const r = result as { blocked?: boolean; error?: string; success?: boolean; message?: string } | undefined;
      if ((decision.tool === "fill" || decision.tool === "select") && r?.success && page) {
        const { target, value, option } = decision.input as { target: string; value?: string; option?: string };
        const f = page.fields.find((x) => x.selector === target);
        if (f) f.value = decision.tool === "select" ? `selected: ${option}` : hasPlaceholder(value ?? "") ? MASK : String(value ?? "").slice(0, 60);
      }

      // Stuck: the same action three times in a row, failing or not, is no progress. Ask the human
      // instead of burning steps. The model's note changes on every retry, so it isn't part of the action.
      const failed = Boolean(r && (r.blocked || r.error || r.success === false));
      const { note: _note, ...same } = decision.input as Record<string, unknown>;
      const key = decision.tool === "observe" ? "" : JSON.stringify([decision.tool, same]);
      failStreak = key && key === failKey ? failStreak + 1 : 1;
      failKey = key;
      if (key && failStreak >= 3) {
        failStreak = 0;
        failKey = "";
        const why = failed ? `it keeps failing: ${String(r?.message ?? r?.error ?? "no reason given").slice(0, 200)}` : "it isn't getting me anywhere";
        const surface = askToSurface(`stuck_${Date.now()}`, {
          title: "I'm stuck",
          reason: `I did "${decision.tool}" three times in a row and ${why}. What should I do?`,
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
        if (a.action === "timeout") return { outcome: "error", error: `Stuck: ${why}`, steps: step };
        hints.push(`You were stuck repeating ${decision.tool}. The human says: ${(a.action === "submit" && a.values.hint) || "try something different"}.`);
      }

      if (decision.tool === "finish" && !(result as { error?: string })?.error) {
        const f = toolSchemas.finish.parse(decision.input);
        return { outcome: "finished", finished: { success: f.success, summary: f.summary }, steps: step };
      }
    }
    return { outcome: "max_steps", steps: maxSteps };
  } catch (e) {
    if (e instanceof StopError || isStopRequested(runId)) {
      await traced({ name: "human.stop", type: "span", metadata: { step } }, async () => undefined);
      return { outcome: "stopped", steps: step };
    }
    return { outcome: "error", error: redact(runId, e instanceof Error ? e.message : String(e)), steps: step };
  }
}
