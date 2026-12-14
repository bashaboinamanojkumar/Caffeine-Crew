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
  if (limits.allowedPayees.length && !limits.allowedPayees.some((p) => parsePayee(p).name.toLowerCase() === req.payee.trim().toLowerCase()))
    return { ok: false, reason: `Payee "${req.payee}" is not on the allowlist.` };
  return { ok: true };
}

/** An allowlist entry may pin the payee's verified account: "Hatchwork Studio#4471" (the last digits are enough). */
export function parsePayee(entry: string): { name: string; account?: string } {
  const [name, account] = entry.split("#");
  return { name: name.trim(), account: account?.replace(/\D/g, "") || undefined };
}

/**
 * Changed bank details: if the allowlist pins this payee's account, the page (text + form values) must show it.
 * A "revised" invoice with the same payee name and a new account fails here. Returns a reason, or undefined.
 */
export function accountMismatch(pageText: string, payee: string, allowedPayees: string[]): string | undefined {
  const pinned = allowedPayees.map(parsePayee).filter((p) => p.account && p.name.toLowerCase() === payee.trim().toLowerCase());
  if (!pinned.length) return undefined;
  const numbers = (pageText.match(/\d[\d-]*\d|\d/g) ?? []).map((n) => n.replace(/\D/g, ""));
  if (pinned.some((p) => numbers.some((n) => n.endsWith(p.account!)))) return undefined;
  return `${payee}'s verified account ends ${pinned[0].account}, and this page doesn't show it. The bank details may have changed: check the vendor record or ask the user before paying.`;
}

/**
 * Does the page (visible text + form values) really show this payee and amount? Returns a reason if not.
 * Amounts are compared as whole numbers on the page, so 42.50 does not match inside 142.50.
 */
export function pageMismatch(pageText: string, payee: string, amountUsd: number): string | undefined {
  const text = pageText.toLowerCase().replace(/,/g, "");
  const numbers = (text.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  if (!numbers.some((n) => Math.abs(n - amountUsd) < 0.005)) return `The amount ${amountUsd.toFixed(2)} is not on the page.`;
  // A checkout that shows an order total charges that total: an item line or a subtotal doesn't cover it.
  // Only a line that starts with "Total" / "Order total" counts ("Total balance" on an accounts page doesn't).
  const total = text.match(/(?:^|\n)\s*(?:order )?total(?: due| to pay| charged)?\s*:?\s*\$?\s*(\d+(?:\.\d+)?)/);
  if (total && Math.abs(Number(total[1]) - amountUsd) >= 0.005)
    return `The page's total is $${Number(total[1]).toFixed(2)}, not the approved $${amountUsd.toFixed(2)}. Remove the extras or ask for the full total.`;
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

/** A form control as the page scan lists it (lib/agent/tools.ts LIST_FIELDS, lib/react-agent PAGE_SCAN). */
export type FormField = { selector: string; label: string; value: string; kind?: string; type?: string; inputType?: string };

/** "$4,250.00", "42.50 USD" -> number. undefined = not a plain amount. */
export function parseAmount(v: string): number | undefined {
  const s = v.replace(/usd|[$\s]/gi, "").replace(/,/g, "");
  return /^\d+(?:\.\d+)?$/.test(s) ? Number(s) : undefined;
}
const norm = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * The form being submitted must hold exactly what was approved: the amount field equals the approved amount (and is
 * under the per-payment cap), the payee name field equals the approved payee (not just contains it), and a pinned
 * account is the account field's value. pageMismatch only asks whether the numbers appear somewhere on the page,
 * so a statement line "$42.50" used to cover a form that pays 4250. Checks only the fields the form has; a page with
 * no amount field (a checkout) keeps the page-level checks. An amount field that can't be read fails closed.
 */
export function formMismatch(fields: FormField[], approved: PaymentRequest, limits: Pick<Limits, "maxPerPaymentUsd" | "allowedPayees">): string | undefined {
  const inputs = fields.filter((f) => (f.kind ?? f.type) === "input" && !/^(checkbox|radio|hidden|password)$/i.test(f.inputType ?? ""));
  // The field's name or id plus its label (not the raw selector: 'input[name="payee.address.street"]' contains "name").
  const key = (f: FormField) => `${f.selector.match(/name=["']?([^"'\]]+)/)?.[1] ?? f.selector} ${f.label}`;
  for (const f of inputs.filter((x) => /amount/i.test(key(x)) && !/verify/i.test(key(x)))) {
    const n = parseAmount(f.value);
    if (n === undefined) return `Can't read the amount field (${f.label || f.selector}: "${f.value}"). Ask the human to check the form.`;
    if (n > limits.maxPerPaymentUsd) return `The amount field holds $${n.toFixed(2)}, over the per-payment limit of $${limits.maxPerPaymentUsd}.`;
    if (Math.abs(n - approved.amountUsd) >= 0.005) return `The amount field holds $${n.toFixed(2)}, not the approved $${approved.amountUsd.toFixed(2)}.`;
  }
  for (const f of inputs.filter((x) => (/payee/i.test(key(x)) && /name/i.test(key(x))) || /^payee:?$/i.test(x.label.trim())))
    if (norm(f.value) !== norm(approved.payee)) return `The payee field holds "${f.value}", not the approved "${approved.payee}".`;
  const pinned = limits.allowedPayees.map(parsePayee).filter((p) => p.account && norm(p.name) === norm(approved.payee));
  if (pinned.length)
    for (const f of inputs.filter((x) => /account/i.test(key(x)) && !/verify|confirm|from/i.test(key(x))))
      if (!pinned.some((p) => f.value.replace(/\D/g, "").endsWith(p.account!)))
        return `${approved.payee}'s verified account ends ${pinned[0].account}, but the account field holds "${f.value}". Ask the user before paying.`;
  return undefined;
}
