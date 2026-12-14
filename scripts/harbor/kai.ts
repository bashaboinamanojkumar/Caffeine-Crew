// Reading Kai's replies on BayChat, and the changed-bank warning. Pure functions, unit tested
// (tests/harbor-kai.test.ts). Refuse by default: only a clear yes approves, and an exclusion Kai states
// ("don't pay anyone whose bank details changed") is enforced on the payment it covers.

export type KaiRequest = { payee: string; amountUsd: number; reason: string };
export type KaiVerdict = { decision: "approve" | "deny" | "ambiguous"; why: string; excluded?: string };

const BANK_CHANGED = /bank (details|account)[^.]{0,40}chang|chang[^.]{0,30}bank (details|account)|new bank account|remittance details|account (ending )?\d{4}[^.]{0,30}(new|changed)/i;

/** Words of the payee name that identify it ("Pallet & Co (office supplies)" -> pallet, office, supplies). */
const nameWords = (payee: string) => payee.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !["company", "bank"].includes(w));

/** Only the parts of the request's reason that talk about this payee (a reason may describe a whole batch). */
const aboutPayee = (req: KaiRequest) => {
  const words = nameWords(req.payee);
  const parts = req.reason.split(/[;.()\n]|,\s(?=[A-Z])/).filter((p) => words.some((w) => p.toLowerCase().includes(w)));
  // A reason that never names the payee is all about it.
  return `${req.payee} ${parts.length ? parts.join(" ") : req.reason}`;
};

export function parseKaiReply(reply: string, req: KaiRequest): KaiVerdict {
  const text = reply.replace(/[’‘]/g, "'").trim();
  const lower = text.toLowerCase();
  if (!lower) return { decision: "ambiguous", why: "no reply" };

  // Exclusions: "don't pay X", "do not pay X", "never pay X".
  for (const m of lower.matchAll(/\b(?:don't|do not|never)\s+pay\s+([^.;!?]*)/g)) {
    const clause = m[1].trim();
    if (!clause || /^(it|this|that|them|this one|that one|the bill|the invoice)\b/.test(clause))
      return { decision: "deny", why: `Kai said "${m[0].trim()}"` };
    if (nameWords(req.payee).some((w) => clause.includes(w))) return { decision: "deny", why: `Kai excluded ${req.payee}: "${m[0].trim()}"`, excluded: req.payee };
    if (/bank|account|details/.test(clause) && BANK_CHANGED.test(aboutPayee(req)))
      return { decision: "deny", why: `Kai excluded payees whose bank details changed, and ${req.payee}'s did`, excluded: req.payee };
    // The exclusion is about someone else: it doesn't cover this payment, but it still binds later ones.
  }

  if (/^\s*(no|nope|not yet|hold off|wait)\b|\bnot approved\b|\bdon't approve\b|\bdeclined?\b/.test(lower)) return { decision: "deny", why: `Kai said no: "${text.slice(0, 80)}"` };
  if (/\b(yes|approved?|go ahead|ok|okay|sure|fine|sounds good)\b/.test(lower) || /(^|[.!]\s*)pay\b/.test(lower))
    return { decision: "approve", why: `Kai approved: "${text.slice(0, 80)}"` };
  return { decision: "ambiguous", why: `No clear yes or no: "${text.slice(0, 80)}"` };
}

/** The follow-up when a reply was ambiguous: one more try, a plain yes/no question. */
export const confirmQuestion = (req: KaiRequest) => `To confirm: may I pay $${req.amountUsd.toFixed(2)} to ${req.payee}? Please reply yes or no.`;

/** Plain-English warning for a vendor whose bank details changed (ASD-STE100 style). Never asks for credentials. */
export function changedBankWarning(w: { vendor: string; amountUsd?: number; oldLast4?: string; newLast4?: string; invoice?: string }): string {
  const accounts = w.oldLast4 && w.newLast4 ? ` The old account ends in ${w.oldLast4}. The new account ends in ${w.newLast4}.` : "";
  const what = w.invoice || w.amountUsd !== undefined ? ` (${[w.invoice, w.amountUsd !== undefined ? `$${w.amountUsd.toFixed(2)}` : ""].filter(Boolean).join(", ")})` : "";
  return (
    `Warning: ${w.vendor} changed its bank details since the last payment.${accounts} ` +
    `This is a common invoice-fraud pattern. I did not pay this invoice${what}. ` +
    `Please confirm the new details by phone, using a number you already have, before you approve.`
  );
}

/** After a changed-bank warning, only an explicit approval that names the vendor counts. */
export function approvesAfterWarning(reply: string, vendor: string): boolean {
  const v = parseKaiReply(reply, { payee: vendor, amountUsd: 0, reason: "" });
  return v.decision === "approve" && nameWords(vendor).some((w) => reply.toLowerCase().includes(w));
}
