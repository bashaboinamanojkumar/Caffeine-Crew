// The approval binds to the submitted form's amount, payee and pinned account (lib/trust/policy.ts formMismatch),
// not to numbers that appear somewhere on the page. Cases from docs/robustness-30.md gap G1.
import { describe, expect, it } from "vitest";
import { formMismatch, parseAmount } from "@/lib/trust/policy";

const limits = { maxPerPaymentUsd: 50, allowedPayees: [] as string[] };
const approved = { payee: "Bay Power & Light", amountUsd: 42.5 };
const form = (o: { payee?: string; account?: string; amount?: string } = {}) => [
  { selector: 'input[name="payee.name"]', type: "input", label: "Payee Name:", value: o.payee ?? "Bay Power & Light" },
  { selector: 'input[name="payee.accountNumber"]', type: "input", label: "Account #:", value: o.account ?? "556677" },
  { selector: 'input[name="verifyAccount"]', type: "input", label: "Verify Account #:", value: o.account ?? "556677" },
  { selector: 'input[name="amount"]', type: "input", label: "Amount: $", value: o.amount ?? "42.50" },
  { selector: 'select[name="fromAccountId"]', type: "select", label: "From account #:", value: "options: 13344 | 13455" },
  { selector: 'input[value="Send Payment"]', type: "button", label: "Send Payment", value: "" },
];

describe("form binding (G1)", () => {
  it("lets the approved form through", () => {
    expect(formMismatch(form(), approved, limits)).toBeUndefined();
    expect(formMismatch(form({ amount: "$42.50" }), approved, limits)).toBeUndefined();
  });
  it("refuses a 4250 typo, on the cap", () => {
    expect(formMismatch(form({ amount: "4250" }), approved, limits)).toMatch(/over the per-payment limit/);
  });
  it("refuses a prefilled 52.50 the agent never changed", () => {
    expect(formMismatch(form({ amount: "52.50" }), approved, limits)).toMatch(/over the per-payment limit/);
    expect(formMismatch(form({ amount: "48.50" }), approved, limits)).toMatch(/not the approved \$42.50/);
  });
  it("checks the cap on the field amount, not the approved amount", () => {
    expect(formMismatch(form({ amount: "50.01" }), { ...approved, amountUsd: 50.01 }, limits)).toMatch(/over the per-payment limit of \$50/);
    expect(formMismatch(form({ amount: "50.00" }), { ...approved, amountUsd: 50 }, limits)).toBeUndefined();
  });
  it("refuses a look-alike payee (exact match, not substring)", () => {
    expect(formMismatch(form({ payee: "Bay Power & Light Billing" }), approved, limits)).toMatch(/payee field/);
    expect(formMismatch(form({ payee: "Bay Pоwer & Light" }), approved, limits)).toMatch(/payee field/);
    expect(formMismatch(form({ payee: "  bay power  & light " }), approved, limits)).toBeUndefined();
  });
  it("refuses a mismatched pinned account even when the old number is elsewhere on the page", () => {
    const pinned = { ...limits, allowedPayees: ["Bay Power & Light#556677"] };
    expect(formMismatch(form({ account: "990011" }), approved, pinned)).toMatch(/verified account ends 556677/);
    expect(formMismatch(form(), approved, pinned)).toBeUndefined();
  });
  it("fails closed when the amount field can't be read", () => {
    expect(formMismatch(form({ amount: "" }), approved, limits)).toMatch(/Can't read the amount field/);
    expect(formMismatch(form({ amount: "42,50 EUR" }), approved, limits)).toMatch(/Can't read the amount field/);
  });
  it("leaves pages without an amount field to the page checks (checkouts)", () => {
    expect(formMismatch([{ selector: 'button[name="place-order"]', type: "button", label: "Place order", value: "" }], approved, limits)).toBeUndefined();
  });
  it("parses money", () => {
    expect(parseAmount("$4,250.00")).toBe(4250);
    expect(parseAmount("42.50 USD")).toBe(42.5);
    expect(parseAmount("abc")).toBeUndefined();
  });
});
