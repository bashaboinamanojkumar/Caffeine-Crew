// Spending limits: the owner sets them in the Wallet. MAX_PER_PAYMENT_USD and MAX_DAILY_USD in .env are only the
// defaults until then. Every check reads them here, so a change applies to the next payment, including in runs
// already going.
import { config } from "../config";
import { read, update, now } from "../store";

export type SpendLimits = { maxPerPaymentUsd: number; maxDailyUsd: number };

/** The largest limit the Wallet accepts: a guard against a typo like 20000 for 200.00, not a policy. */
export const LIMIT_CEILING_USD = 10_000;

export function getLimits(): SpendLimits & { allowedPayees: string[]; custom: boolean } {
  const saved = read().limits;
  return {
    maxPerPaymentUsd: saved?.maxPerPaymentUsd ?? config.trust.maxPerPaymentUsd,
    maxDailyUsd: saved?.maxDailyUsd ?? config.trust.maxDailyUsd,
    allowedPayees: config.trust.allowedPayees,
    custom: Boolean(saved),
  };
}

const cents = (n: number) => Math.round(n * 100) / 100;
const usd = (n: number) => `$${n.toFixed(2)}`;

export function setLimits(input: { maxPerPaymentUsd?: unknown; maxDailyUsd?: unknown }): { ok: true; limits: SpendLimits } | { ok: false; reason: string } {
  const per = Number(input.maxPerPaymentUsd);
  const day = Number(input.maxDailyUsd);
  if (!Number.isFinite(per) || per <= 0) return { ok: false, reason: "The per-payment limit must be more than $0." };
  if (!Number.isFinite(day) || day <= 0) return { ok: false, reason: "The daily limit must be more than $0." };
  if (per > LIMIT_CEILING_USD || day > LIMIT_CEILING_USD) return { ok: false, reason: `Limits go up to ${usd(LIMIT_CEILING_USD)}.` };
  if (per > day) return { ok: false, reason: `One payment can't be more than the daily limit: ${usd(per)} is over ${usd(day)}.` };
  const limits = { maxPerPaymentUsd: cents(per), maxDailyUsd: cents(day) };
  update((db) => {
    db.limits = { ...limits, updatedAt: now() };
  });
  return { ok: true, limits };
}
