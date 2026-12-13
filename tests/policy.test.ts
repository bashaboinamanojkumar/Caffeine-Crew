import { describe, expect, it } from "vitest";
import { checkDuplicate, checkSpend, isSensitiveLabel, pageMismatch } from "@/lib/trust/policy";

const limits = { maxPerPaymentUsd: 100, maxDailyUsd: 150, allowedPayees: [] as string[] };

describe("spend limits", () => {
  it("allows a payment under both limits", () => expect(checkSpend({ payee: "A", amountUsd: 42.5 }, 0, limits)).toEqual({ ok: true }));
  it("blocks over the per-payment limit", () => expect(checkSpend({ payee: "A", amountUsd: 100.01 }, 0, limits).ok).toBe(false));
  it("blocks over the daily limit", () => expect(checkSpend({ payee: "A", amountUsd: 60 }, 100, limits).ok).toBe(false));
  it("rejects negative and NaN amounts", () => {
    expect(checkSpend({ payee: "A", amountUsd: -1 }, 0, limits).ok).toBe(false);
    expect(checkSpend({ payee: "A", amountUsd: NaN }, 0, limits).ok).toBe(false);
  });
  it("enforces the payee allowlist, case-insensitively", () => {
    const l = { ...limits, allowedPayees: ["Bay Power & Light"] };
    expect(checkSpend({ payee: "bay power & light", amountUsd: 1 }, 0, l).ok).toBe(true);
    expect(checkSpend({ payee: "Scam LLC", amountUsd: 1 }, 0, l).ok).toBe(false);
  });
});

describe("sensitive buttons", () => {
  it.each(["Send Payment", "Pay now", "Confirm", "Cancel membership", "Submit dispute", "Place order"])("%s needs approval", (l) =>
    expect(isSensitiveLabel(l)).toBe(true));
  it.each(["Bill Pay", "Transfer Funds", "Payments", "Accounts Overview", "Payee Name", "Next", "Search"])("%s does not", (l) => expect(isSensitiveLabel(l)).toBe(false));
});

describe("page cross-check", () => {
  const page = "Bill Payment Service\nBay Power & Light\n556677\n42.50";
  it("passes when payee and amount are on the page", () => expect(pageMismatch(page, "Bay Power & Light", 42.5)).toBeUndefined());
  it("catches a different amount", () => expect(pageMismatch(page, "Bay Power & Light", 425)).toMatch(/amount/));
  it("catches a different payee", () => expect(pageMismatch(page, "Scam LLC", 42.5)).toMatch(/payee/));
  it("ignores thousands separators", () => expect(pageMismatch("Rent 2,450.00 BayRent", "BayRent", 2450)).toBeUndefined());
  it("does not find 42.50 inside 142.50", () => expect(pageMismatch("Bay Power & Light\n142.50", "Bay Power & Light", 42.5)).toMatch(/amount/));
  it("matches 42.5 written as $42.50", () => expect(pageMismatch("Pay $42.50 to Bay Power & Light", "Bay Power & Light", 42.5)).toBeUndefined());
});

describe("one payment per invoice", () => {
  const past = [{ invoiceId: "bay-power-2026-12", payee: "Bay Power & Light", amountUsd: 42.5, runId: "run_1", at: "2026-12-13T22:00:00Z" }];
  it("refuses the same invoice twice", () => expect(checkDuplicate({ invoiceId: "bay-power-2026-12" }, past).ok).toBe(false));
  it("allows a different invoice", () => expect(checkDuplicate({ invoiceId: "bay-power-2027-01" }, past)).toEqual({ ok: true }));
  it("skips requests without an invoice id", () => expect(checkDuplicate({}, past)).toEqual({ ok: true }));
});
