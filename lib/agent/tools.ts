// The agent's tools. Each one is a thin call to the Notte session API, wrapped in a traceroot span
// and appended to the run's local step log.
//
// Trust gate: any click on a button that commits money or an irreversible change (see isSensitiveLabel)
// is blocked unless this run holds an approved, unused approval. One approval = one commit click.
import { tool } from "ai";
import { z } from "zod";
import { notte } from "../notte";
import { observe as traced, updateCurrentSpan } from "../tracing";
import { read, update, now } from "../store";
import { accountMismatch, formMismatch, isSensitiveLabel, pageMismatch } from "../trust/policy";
import { config } from "../config";
import { consumeApproval, requestApproval } from "../trust/approvals";
import { getLimits } from "../trust/limits";
import { latestInboundEmails } from "../adapters/primitive";
import { redact, resolveSecrets } from "../react-agent/secrets";

type Element = { id: string; type: string; label: string };
export type ToolCtx = {
  runId: string;
  sessionId: string;
  elements: Map<string, Element>;
  /** The bill being paid, if known. Approvals carry it so the same invoice is never submitted twice. */
  invoiceId?: string;
  finished?: { success: boolean; summary: string };
};

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n...[truncated]` : s);

function log(ctx: ToolCtx, name: string, input: unknown, output: unknown, blocked = false) {
  update((db) => {
    const run = db.runs.find((r) => r.id === ctx.runId);
    run?.steps.push({ at: now(), tool: name, input: redact(ctx.runId, input), output: redact(ctx.runId, output), ...(blocked ? { blocked } : {}) });
  });
}

/** Wrap a tool body: traced span + step log. */
function step<I, O>(ctx: ToolCtx, name: string, fn: (input: I) => Promise<O>) {
  return async (input: I) => {
    const out = await traced({ name: `tool.${name}`, type: "tool" }, async (i: I) => {
      try {
        return await fn(i);
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) } as O;
      }
    }, input);
    const blocked = typeof out === "object" && out !== null && "blocked" in out;
    log(ctx, name, input, out, blocked);
    return redact(ctx.runId, out);
  };
}

// Form controls straight from the DOM. Notte's observe can miss bare <input>s with no label/id
// (e.g. ParaBank's Bill Pay form), so we list them ourselves and let the agent target them by CSS selector.
export const LIST_FIELDS = `(() => {
  const path = (e) => { const p = []; for (; e && e.nodeType === 1 && e !== document.body; e = e.parentElement) {
    let i = 1, s = e; while ((s = s.previousElementSibling)) if (s.tagName === e.tagName) i++;
    p.unshift(e.tagName.toLowerCase() + ':nth-of-type(' + i + ')'); } return 'body > ' + p.join(' > '); };
  const q = (v) => JSON.stringify(String(v));
  return [...document.querySelectorAll('input:not([type=hidden]),select,textarea,button,[role=button]')]
    .filter((e) => e.getClientRects().length).slice(0, 60).map((e) => {
      const tag = e.tagName.toLowerCase(), type = (e.getAttribute('type') || '').toLowerCase();
      const isBtn = tag === 'button' || type === 'button' || type === 'submit' || e.getAttribute('role') === 'button';
      const selector = e.id ? '#' + CSS.escape(e.id) : e.name ? tag + '[name=' + q(e.name) + ']' : isBtn && e.value ? tag + '[value=' + q(e.value) + ']' : path(e);
      const label = (e.getAttribute('aria-label') || (e.labels && e.labels[0] && e.labels[0].innerText) || e.placeholder
        || (isBtn ? e.value || e.innerText : '') || (e.closest('tr,li,p,div') || e).innerText.split('\\n')[0] || e.name || '').trim();
      const value = tag === 'select' ? 'options: ' + [...e.options].map((o) => o.text).slice(0, 8).join(' | ') : type === 'password' ? '' : String(e.value || '');
      return { selector, type: isBtn ? 'button' : tag === 'select' ? 'select' : 'input', label: label.slice(0, 80), value: value.slice(0, 60) };
    });
})()`;

async function refreshElements(ctx: ToolCtx) {
  const n = notte().sessions;
  // Sequential on purpose: two page operations at once on one session can step on each other.
  const obs = await n.observe(ctx.sessionId, {});
  const js = await n.execute(ctx.sessionId, { type: "evaluate_js", code: LIST_FIELDS }).catch((e) => ({ success: false, message: String(e), data: undefined }));
  if (!js.success) console.warn(`[observe] form field scan failed: ${js.message?.slice(0, 200)}`);
  ctx.elements.clear();
  for (const a of (obs.space?.interaction_actions ?? []) as Array<Record<string, string>>) {
    const label = a.text_label || a.accessible_name || a.description || "";
    ctx.elements.set(a.id, { id: a.id, type: a.type, label: label.replace(/\s+/g, " ").slice(0, 120) });
  }
  let fields: Array<{ selector: string; type: string; label: string; value: string }> = [];
  try {
    const raw = (js?.data as { markdown?: string } | undefined)?.markdown;
    fields = raw ? JSON.parse(raw) : [];
  } catch {}
  for (const f of fields) ctx.elements.set(f.selector, { id: f.selector, type: f.type, label: f.label });
  return { obs, fields };
}

/** Notte element id (e.g. "B1") or CSS selector -> execute() target. */
const target = (ref: string) => (/^[A-Z]{1,2}\d+$/.test(ref) ? { id: ref } : { selector: ref });

/** Label of the element a click would hit. undefined = we could not tell (treated as sensitive). */
async function labelFor(ctx: ToolCtx, ref: string): Promise<string | undefined> {
  if (!ctx.elements.has(ref)) await refreshElements(ctx);
  const known = ctx.elements.get(ref);
  if (known) return known.label;
  if (/^[A-Z]{1,2}\d+$/.test(ref)) return undefined;
  const r = await notte().sessions.execute(ctx.sessionId, {
    type: "evaluate_js",
    code: `(() => { const e = document.querySelector(${JSON.stringify(ref)}); return e ? (e.value || e.innerText || e.getAttribute('aria-label') || '').trim() : null; })()`,
  }).catch(() => undefined);
  const raw = (r?.data as { markdown?: string } | undefined)?.markdown;
  return raw && raw !== "null" ? raw.replace(/^"|"$/g, "") : undefined;
}

/** The page's visible text plus every form value, for checking payee and amount against an approval. */
async function pageWithValues(ctx: ToolCtx): Promise<string> {
  const r = await notte().sessions.execute(ctx.sessionId, {
    type: "evaluate_js",
    code: `(() => document.body.innerText + "\\n" + [...document.querySelectorAll("input,select,textarea")].map((e) => e.tagName === "SELECT" ? e.options[e.selectedIndex]?.text : e.value).join("\\n"))()`,
  });
  return String((r.data as { markdown?: string } | undefined)?.markdown ?? "");
}

/**
 * Block commit clicks without an approval. Fails closed: unknown targets are refused, without using up the approval.
 * The approval covers one payee and one amount: if the form changed since it was approved, the click is refused.
 */
async function gate(ctx: ToolCtx, ref: string, operation: string) {
  const label = await labelFor(ctx, ref);
  // Every gate decision lands on the click's span, so a judge can replay why a click was allowed or refused.
  const verdict = (blocked: string | undefined, approvalId?: string) => {
    updateCurrentSpan({ metadata: { trust_gate: blocked ? "blocked" : "allowed", label: label ?? ref, ...(approvalId ? { approvalId } : {}), ...(blocked ? { reason: blocked } : {}) } });
    return blocked ? { blocked: true, message: blocked } : undefined;
  };
  if (label === undefined) return verdict(`No element matches "${ref}". Use an id or selector exactly as listed by observe.`);
  if (operation !== "PRESS_ENTER" && !isSensitiveLabel(label)) return undefined;
  const approval = read().approvals.find((a) => a.runId === ctx.runId && a.status === "approved" && !a.used);
  if (!approval) return verdict(`"${label}" commits a payment or an irreversible change. Call request_approval first, then click it again.`);
  const page = await pageWithValues(ctx);
  // The form being submitted must hold the approved amount, payee and (pinned) account, not just show them somewhere.
  const { fields } = await refreshElements(ctx);
  const mismatch =
    formMismatch(fields, approval, getLimits()) ?? pageMismatch(page, approval.payee, approval.amountUsd) ?? accountMismatch(page, approval.payee, config.trust.allowedPayees);
  if (mismatch)
    return verdict(`The page no longer matches what was approved ($${approval.amountUsd.toFixed(2)} to ${approval.payee}): ${mismatch}`, approval.id);
  if (consumeApproval(ctx.runId)) return verdict(undefined, approval.id);
  return verdict("The approval was already used.", approval.id);
}

export function buildTools(ctx: ToolCtx) {
  const n = () => notte().sessions;
  return {
    observe: tool({
      description: "Look at the current page: URL, readable text, interactive elements (ids like B1, I2) and form fields (CSS selectors).",
      inputSchema: z.object({}),
      execute: step(ctx, "observe", async () => {
        const { obs, fields } = await refreshElements(ctx);
        const scraped = await n().scrape(ctx.sessionId, {}).catch(() => undefined);
        const notteIds = [...ctx.elements.values()].filter((e) => /^[A-Z]{1,2}\d+$/.test(e.id)).slice(0, 60);
        return {
          url: obs.metadata?.url,
          title: obs.metadata?.title,
          text: truncate(String((scraped as { markdown?: string } | undefined)?.markdown ?? ""), 4000),
          elements: notteIds.map((e) => `${e.id} | ${e.type} | ${e.label}`),
          formFields: fields.map((f) => `${f.selector} | ${f.type} | ${f.label}${f.value ? ` | ${f.value}` : ""}`),
        };
      }),
    }),

    goto: tool({
      description: "Navigate the browser to a URL.",
      inputSchema: z.object({ url: z.string().url() }),
      execute: step(ctx, "goto", async ({ url }: { url: string }) => {
        const r = await n().execute(ctx.sessionId, { type: "goto", url });
        return { success: r.success, message: r.message };
      }),
    }),

    fill: tool({
      description: "Type a value into an input. target = element id or CSS selector from observe. {{secret:...}} placeholders are typed as their real value.",
      inputSchema: z.object({ target: z.string(), value: z.string() }),
      execute: step(ctx, "fill", async ({ target: ref, value }: { target: string; value: string }) => {
        const r = await n().execute(ctx.sessionId, { type: "fill", ...target(ref), value: resolveSecrets(ctx.runId, value) });
        return { success: r.success, message: r.message };
      }),
    }),

    select: tool({
      description: "Choose a dropdown option by its visible text. target = element id or CSS selector from observe.",
      inputSchema: z.object({ target: z.string(), option: z.string() }),
      execute: step(ctx, "select", async ({ target: ref, option }: { target: string; option: string }) => {
        const r = await n().execute(ctx.sessionId, { type: "select_dropdown_option", ...target(ref), value: option });
        return { success: r.success, message: r.message };
      }),
    }),

    click: tool({
      description: "Click an element. target = element id or CSS selector from observe. Payment/submit/cancel buttons need request_approval first.",
      inputSchema: z.object({ target: z.string() }),
      execute: step(ctx, "click", async ({ target: ref }: { target: string }) => {
        const blocked = await gate(ctx, ref, "CLICK");
        if (blocked) return blocked;
        const r = await n().execute(ctx.sessionId, { type: "click", ...target(ref) });
        return { success: r.success, message: r.message };
      }),
    }),

    act: tool({
      description: "Let Notte do one step from a plain-English instruction, e.g. 'open the Bill Pay page'. Same approval rule as click.",
      inputSchema: z.object({ instruction: z.string() }),
      execute: step(ctx, "act", async ({ instruction }: { instruction: string }) => {
        // Dry run first so we can see which element Notte would touch, and gate it.
        const plan = await n().act(ctx.sessionId, { instruction, dry_run: true });
        if (plan.target && (plan.operation === "CLICK" || plan.operation === "PRESS_ENTER")) {
          const blocked = await gate(ctx, String(plan.target), String(plan.operation));
          if (blocked) return blocked;
        }
        if (!plan.action) return { success: false, message: plan.message ?? "Notte found nothing to do." };
        const r = await n().execute(ctx.sessionId, plan.action as never);
        return { success: r.success, message: r.message };
      }),
    }),

    request_approval: tool({
      description:
        "Ask the human to approve a payment or irreversible action BEFORE clicking its button. Blocks until they answer. Hard spend limits apply.",
      inputSchema: z.object({
        action: z.string().describe("e.g. 'bill payment'"),
        payee: z.string(),
        amountUsd: z.number(),
        reason: z.string().describe("One line the human will read on their phone."),
      }),
      execute: step(ctx, "request_approval", async (input: { action: string; payee: string; amountUsd: number; reason: string }) => {
        // Cross-check the claim against what is actually on the page (text + form values) before bothering the human.
        const page = await pageWithValues(ctx);
        const mismatch = pageMismatch(page, input.payee, input.amountUsd) ?? accountMismatch(page, input.payee, config.trust.allowedPayees);
        if (mismatch) return { approved: false, status: "denied", reason: `${mismatch} Fix the form first.` };
        update((db) => {
          const r = db.runs.find((x) => x.id === ctx.runId);
          if (r) r.status = "waiting_approval";
        });
        const a = await requestApproval({ runId: ctx.runId, ...input, invoiceId: ctx.invoiceId });
        updateCurrentSpan({
          metadata: { trust_approval: a.status, approvalId: a.id, decidedBy: a.decidedBy ?? "", payee: a.payee, amountUsd: a.amountUsd, invoiceId: a.invoiceId ?? "none" },
        });
        update((db) => {
          const r = db.runs.find((x) => x.id === ctx.runId);
          if (r) r.status = "running";
        });
        return { approved: a.status === "approved", status: a.status, reason: a.decidedBy };
      }),
    }),

    check_inbox: tool({
      description: "Read the latest emails in the agent's inbox (receipts, one-time codes).",
      inputSchema: z.object({}),
      execute: step(ctx, "check_inbox", async () => ({ emails: latestInboundEmails() })),
    }),

    finish: tool({
      description: "End the run. Call exactly once, with an honest summary of what happened.",
      inputSchema: z.object({ success: z.boolean(), summary: z.string() }),
      execute: step(ctx, "finish", async (input: { success: boolean; summary: string }) => {
        ctx.finished = input;
        return { ok: true };
      }),
    }),
  };
}
