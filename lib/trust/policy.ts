// Spend limits and "is this a commit button?" rules. Pure functions, unit tested in tests/policy.test.ts.

export type Limits = { maxPerPaymentUsd: number; maxDailyUsd: number; allowedPayees: string[] };
export type PaymentRequest = { payee: string; amountUsd: number };
export type Decision = { ok: true } | { ok: false; reason: string };

/** Labels that commit money or irreversible account changes. Clicking one needs an approved request. */
const SENSITIVE = /\b(pay|payment|send|submit|confirm|place order|purchase|buy|checkout|transfer|authori[sz]e|cancel|unsubscribe|terminate|dispute|delete|close account)\b/i;

/** Menu/nav labels that contain those words but only open a page. Extend for your target site. */
const NAVIGATION = /^(bill ?pay|pay bills|payments?|payment history|billing|transfer funds|transfers|disputes|subscriptions?)$/i;

export function isSensitiveLabel(label: string): boolean {
  const l = label.trim();
  return SENSITIVE.test(l) && !NAVIGATION.test(l);
}

/** Hard limits, checked before a human is even asked. Over-limit requests are denied outright. */
export function checkSpend(req: PaymentRequest & { limitUsd?: number }, spentTodayUsd: number, limits: Limits): Decision {
  if (!Number.isFinite(req.amountUsd) || req.amountUsd < 0) return { ok: false, reason: "Amount must be a non-negative number." };
  // The limit the human set for this one purchase (lib/purchases.ts) comes first: it is the tightest.
  if (req.limitUsd !== undefined && req.amountUsd > req.limitUsd + 0.005)
    return { ok: false, reason: `$${req.amountUsd.toFixed(2)} is over your limit of $${req.limitUsd.toFixed(2)} for this purchase.` };
  if (req.amountUsd > limits.maxPerPaymentUsd)
    return { ok: false, reason: `$${req.amountUsd} is over the per-payment limit of $${limits.maxPerPaymentUsd}.` };
  if (spentTodayUsd + req.amountUsd > limits.maxDailyUsd)
    return { ok: false, reason: `Would bring today's total to $${spentTodayUsd + req.amountUsd}, over the daily limit of $${limits.maxDailyUsd}.` };
  if (limits.allowedPayees.length && !limits.allowedPayees.some((p) => p.toLowerCase() === req.payee.trim().toLowerCase()))
    return { ok: false, reason: `Payee "${req.payee}" is not on the allowlist.` };
  return { ok: true };
}

/**
 * Does the page (visible text + form values) really show this payee and amount? Returns a reason if not.
 * Amounts are compared as whole numbers on the page, so 42.50 does not match inside 142.50.
 */
export function pageMismatch(pageText: string, payee: string, amountUsd: number): string | undefined {
  const text = pageText.toLowerCase().replace(/,/g, "");
  const numbers = (text.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  if (!numbers.some((n) => Math.abs(n - amountUsd) < 0.005)) return `The amount ${amountUsd.toFixed(2)} is not on the page.`;
  if (!text.includes(payee.trim().toLowerCase())) return `The payee "${payee}" is not on the page.`;
  return undefined;
}

export type PastPayment = { invoiceId?: string; payee: string; amountUsd: number; runId: string; at: string };

/**
 * One payment per bill. If this invoice already had a payment submitted (an approval used on a commit click),
 * refuse: a retry after a lost confirmation, or "Run again", would pay twice. Requests without an invoice id
 * are not checked here (the daily cap still applies).
 */
export function checkDuplicate(req: { invoiceId?: string }, past: PastPayment[]): Decision {
  if (!req.invoiceId) return { ok: true };
  const prior = past.find((p) => p.invoiceId === req.invoiceId);
  if (!prior) return { ok: true };
  return {
    ok: false,
    reason:
      `Invoice ${req.invoiceId} already had a payment of $${prior.amountUsd.toFixed(2)} to ${prior.payee} submitted at ${prior.at} (run ${prior.runId}). ` +
      `Don't pay again: check account activity for that debit. If the bill really is unpaid, a human must start a new invoice.`,
  };
}
