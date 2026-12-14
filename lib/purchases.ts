// Purchases: anything the human asks the agent to pay for. Before the agent starts:
// 1. the Wallet must hold a valid way to pay on that site (lib/wallet.ts pickPaymentMethod);
// 2. the human sets a spending limit for this one purchase.
// During the run, a payment approval over that limit is refused without asking (lib/trust/policy.ts).
import { getLimits } from "./trust/limits";
import { read, update, id, now, type Purchase } from "./store";
import { pickPaymentMethod } from "./wallet";

/** "pay it, up to $50", "limit 60", "max $45.00", "no more than 70". */
export function parseLimit(text: string): number | undefined {
  const m = text.match(/\b(?:limit(?:\s+(?:is|of|to|at))?|up\s+to|max(?:imum)?|no\s+more\s+than|at\s+most|cap(?:\s+(?:it\s+)?at)?|budget(?:\s+of)?)\s*:?\s*\$?\s*(\d{1,6}(?:\.\d{1,2})?)\b/i);
  return m ? Number(m[1]) : undefined;
}

/** A reply to "what's the limit?": "50", "$50", "50.00", "limit 50". */
export function parseLimitReply(text: string): number | undefined {
  const t = text.trim();
  const bare = t.match(/^\$?\s*(\d{1,6}(?:\.\d{1,2})?)\s*(?:usd|dollars?)?\.?$/i);
  return bare ? Number(bare[1]) : parseLimit(t);
}

export const getPurchase = (pid?: string) => (pid ? read().purchases.find((p) => p.id === pid) : undefined);
/** The purchase in this conversation that is still waiting on the human (a limit or a payment method). */
export const openPurchase = (cid: string) =>
  [...read().purchases].reverse().find((p) => p.conversationId === cid && (p.status === "needs_limit" || p.status === "needs_payment_method"));

export function updatePurchase(pid: string, patch: Partial<Purchase>) {
  return update((db) => {
    const p = db.purchases.find((x) => x.id === pid);
    if (p) Object.assign(p, patch, { updatedAt: now() });
    return p;
  });
}

export type NewPurchase = Pick<Purchase, "conversationId" | "title" | "merchant" | "host" | "task"> & {
  expectedUsd?: number;
  limitUsd?: number;
  invoiceId?: string;
  needsBankAccount?: boolean;
};

/** Create the purchase and check the Wallet. Its status says what the human must do next, if anything. */
export function createPurchase(n: NewPurchase): { purchase: Purchase; reason?: string } {
  const pick = pickPaymentMethod(n.host, { needsBankAccount: n.needsBankAccount });
  const p: Purchase = {
    id: id("pur"),
    conversationId: n.conversationId,
    title: n.title,
    merchant: n.merchant,
    host: n.host,
    task: n.task,
    ...(n.expectedUsd !== undefined ? { expectedUsd: n.expectedUsd } : {}),
    ...(n.invoiceId ? { invoiceId: n.invoiceId } : {}),
    status: "method" in pick ? "needs_limit" : "needs_payment_method",
    ...("method" in pick ? { paymentMethodId: pick.method.id } : {}),
    createdAt: now(),
    updatedAt: now(),
  };
  update((db) => void db.purchases.push(p));
  if (!("method" in pick)) return { purchase: p, reason: pick.reason };
  if (n.limitUsd !== undefined) {
    const r = setLimit(p.id, n.limitUsd);
    return r.ok ? { purchase: r.purchase } : { purchase: getPurchase(p.id)!, reason: r.reason };
  }
  return { purchase: p };
}

/** The human picked a payment method after all (added one to the Wallet): check again. */
export function recheckPaymentMethod(pid: string, needsBankAccount = false): { purchase: Purchase; reason?: string } {
  const p = getPurchase(pid)!;
  const pick = pickPaymentMethod(p.host, { needsBankAccount });
  if (!("method" in pick)) return { purchase: p, reason: pick.reason };
  return { purchase: updatePurchase(pid, { status: "needs_limit", paymentMethodId: pick.method.id })! };
}

/** Set this purchase's limit. It can't exceed the wallet-wide per-payment cap, or sit below the amount asked for. */
export function setLimit(pid: string, limitUsd: number): { ok: true; purchase: Purchase } | { ok: false; reason: string } {
  const p = getPurchase(pid);
  if (!p) return { ok: false, reason: "That purchase is gone." };
  if (p.status !== "needs_limit") return { ok: false, reason: p.status === "needs_payment_method" ? "Add a payment method first." : "This purchase already has a limit." };
  if (!Number.isFinite(limitUsd) || limitUsd <= 0) return { ok: false, reason: "The limit must be more than $0." };
  const cap = getLimits().maxPerPaymentUsd;
  if (limitUsd > cap) return { ok: false, reason: `$${limitUsd.toFixed(2)} is over your Wallet's cap of $${cap.toFixed(2)} per payment. Pick a lower limit.` };
  if (p.expectedUsd !== undefined && limitUsd + 0.005 < p.expectedUsd)
    return { ok: false, reason: `You asked me to pay $${p.expectedUsd.toFixed(2)}, so a $${limitUsd.toFixed(2)} limit would block it. Set at least $${p.expectedUsd.toFixed(2)}.` };
  return { ok: true, purchase: updatePurchase(pid, { limitUsd: Math.round(limitUsd * 100) / 100 })! };
}
