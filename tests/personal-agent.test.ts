// The personal agent shell: Avatar trust, conversations on every channel, the Wallet, and per-purchase limits.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Plan } from "@/lib/router";

beforeEach(() => {
  vi.resetModules();
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "pa-"));
  process.env.MAX_PER_PAYMENT_USD = "100";
  process.env.MAX_DAILY_USD = "200";
  process.env.PHOTON_MOCK = "1";
  process.env.PRIMITIVE_MOCK = "1";
  process.env.NOTIFY_EMAIL = "owner@example.com";
  process.env.OWNER_PHONE = "+1 (415) 555-0100";
});

/** In-memory vault: what the Wallet would send to Notte. */
function fakeVault() {
  const vaults: Record<string, { logins: Record<string, unknown>; card?: { card_holder_name: string; card_number: string; card_cvv: string; card_full_expiration: string } }> = {};
  return {
    vaults,
    api: {
      async create() {
        const vid = `v${Object.keys(vaults).length + 1}`;
        vaults[vid] = { logins: {} };
        return vid;
      },
      async addLogin(v: string, url: string, c: unknown) { vaults[v].logins[url] = c; },
      async deleteLogin(v: string, url: string) { delete vaults[v].logins[url]; },
      async setCard(v: string, card: NonNullable<(typeof vaults)[string]["card"]>) { vaults[v].card = card; },
      async getCard(v: string) { return vaults[v].card!; },
      async deleteCard(v: string) { delete vaults[v].card; },
    },
  };
}

const load = async () => ({
  ...(await import("@/lib/store")),
  ...(await import("@/lib/owner")),
  ...(await import("@/lib/wallet")),
  ...(await import("@/lib/purchases")),
  ...(await import("@/lib/conversations")),
  ...(await import("@/lib/inbound")),
});

/** A run that can't open a browser: enough to see it start, with no network. */
const noBrowser = { openBrowser: async () => { throw new Error("no browser in tests"); }, learn: false };

const stripePlan: Plan = {
  kind: "web_task",
  title: "Buy the cream on the Stripe demo",
  startUrl: "https://checkout.stripe.dev/checkout",
  instructions: "Pay for the item in the demo checkout with the Wallet card.",
  isPurchase: true,
  merchant: "Stripe demo store",
  amountUsd: 28.8,
};

describe("Avatar trust", () => {
  it("obeys only the owner's email and phone; the web app is always the owner", async () => {
    const { isTrusted, trustSender } = await load();
    expect(isTrusted("web", undefined)).toBe(true);
    expect(isTrusted("email", "Owner <OWNER@example.com>")).toBe(true);
    expect(isTrusted("email", "someone@else.com")).toBe(false);
    expect(isTrusted("photon", "+14155550100")).toBe(true);
    expect(isTrusted("photon", "+14155550199")).toBe(false);
    expect(isTrusted("photon", undefined)).toBe(false);
    trustSender("email", "Pat <pat@example.com>");
    expect(isTrusted("email", "pat@example.com")).toBe(true);
  });
});

describe("limits", () => {
  it("reads a limit from the request or a reply", async () => {
    const { parseLimit, parseLimitReply } = await load();
    expect(parseLimit("Pay my electric bill, up to $50")).toBe(50);
    expect(parseLimit("buy it, limit 45.5")).toBe(45.5);
    expect(parseLimit("no more than 70 dollars")).toBe(70);
    expect(parseLimit("buy 2 batteries")).toBeUndefined();
    expect(parseLimitReply("$60")).toBe(60);
    expect(parseLimitReply("60.00 usd")).toBe(60);
    expect(parseLimitReply("what?")).toBeUndefined();
  });

  it("the per-purchase limit blocks a payment over it, before the Wallet caps", async () => {
    const { checkSpend } = await import("@/lib/trust/policy");
    const limits = { maxPerPaymentUsd: 100, maxDailyUsd: 200, allowedPayees: [] };
    expect(checkSpend({ payee: "X", amountUsd: 30, limitUsd: 30 } as never, 0, limits).ok).toBe(true);
    const over = checkSpend({ payee: "X", amountUsd: 30.01, limitUsd: 30 } as never, 0, limits);
    expect(over.ok).toBe(false);
    expect(over.ok ? "" : over.reason).toMatch(/over your limit of \$30.00 for this purchase/);
  });
});

describe("Wallet", () => {
  it("checks cards, keeps one card in the vault, and stores no secret locally", async () => {
    const m = await load();
    const v = fakeVault();
    m.setVaultApiForTests(v.api);
    expect(m.luhnOk("4242 4242 4242 4242")).toBe(true);
    expect(m.luhnOk("4242 4242 4242 4241")).toBe(false);
    expect(m.cardExpired("01/20")).toBe(true);
    await expect(m.setCard({ holder: "T", number: "4242424242424241", exp: "12/30", cvv: "123" })).rejects.toThrow(/isn't valid/);
    const pm = await m.setCard({ holder: "Test Holder", number: "4242 4242 4242 4242", exp: "12/30", cvv: "123" });
    expect(pm.label).toMatch(/4242$/);
    expect(Object.values(v.vaults)[0].card?.card_number).toBe("4242424242424242");
    const raw = fs.readFileSync(path.join(process.env.DATA_DIR!, "db.json"), "utf8");
    expect(raw).not.toContain("4242424242424242");
    expect(raw).not.toMatch(/"card_cvv"|"123"/);
    await m.setCard({ holder: "Test Holder", number: "5555555555554444", exp: "11/29", cvv: "321" });
    expect(m.read().wallet.paymentMethods.filter((p) => p.kind === "card")).toHaveLength(1);
    m.setVaultApiForTests(undefined);
  });

  it("a bank bill needs an account at that bank; anything else can use the card", async () => {
    const m = await load();
    m.setVaultApiForTests(fakeVault().api);
    expect("reason" in m.pickPaymentMethod("shop.example.com")).toBe(true);
    await m.setCard({ holder: "Test Holder", number: "4242424242424242", exp: "12/30", cvv: "123" });
    expect("method" in m.pickPaymentMethod("shop.example.com")).toBe(true);
    expect("reason" in m.pickPaymentMethod("localhost", { needsBankAccount: true })).toBe(true);
    m.addBankAccount({ label: "Checking", site: "http://localhost:3000/gym/bank" });
    const pick = m.pickPaymentMethod("localhost", { needsBankAccount: true });
    expect("method" in pick && pick.method.kind).toBe("bank_account");
    m.setVaultApiForTests(undefined);
  });
});

describe("conversations", () => {
  it("joins replies to the same thread: email by subject, texts by space", async () => {
    const { findOrCreateConversation } = await load();
    const a = findOrCreateConversation({ channel: "email", from: "owner@example.com", subject: "Pay my bill", text: "pay it" });
    const b = findOrCreateConversation({ channel: "email", from: "Owner <owner@example.com>", subject: "Re: Pay my bill", text: "50" });
    const c = findOrCreateConversation({ channel: "email", from: "owner@example.com", subject: "Something else", text: "hi" });
    expect(b.id).toBe(a.id);
    expect(c.id).not.toBe(a.id);
    const s1 = findOrCreateConversation({ channel: "photon", from: "+14155550100", spaceId: "sp1", text: "hi" });
    const s2 = findOrCreateConversation({ channel: "photon", from: "+14155550100", spaceId: "sp1", text: "again" });
    expect(s2.id).toBe(s1.id);
  });

  it("relays an approval with a short reply code, and never a secret", async () => {
    const { findOrCreateConversation, relayText, update } = await load();
    const c = findOrCreateConversation({ channel: "photon", from: "+14155550100", spaceId: "sp1", text: "buy" });
    update((db) => void db.approvals.push({ id: "apr_abcdef123456", runId: "r1", action: "purchase", payee: "Stripe demo store", amountUsd: 28.8, limitUsd: 30, reason: "Total on the page", status: "pending", createdAt: "" } as never));
    const ev = { id: "e1", runId: "r1", role: "agent", kind: "approval", approvalId: "apr_abcdef123456", text: "Pay $28.80 to Stripe demo store?", at: "" };
    const t = relayText(ev as never, c) ?? "";
    expect(t).toMatch(/\$28.80 to Stripe demo store\? \(your limit for this purchase: \$30.00\)/);
    expect(t).toMatch(/yes 123456/);
  });
});

describe("handleInbound", () => {
  it("drops a retried webhook and ignores strangers, with no reply", async () => {
    const { handleInbound, read } = await load();
    const r1 = await handleInbound({ channel: "email", from: "owner@example.com", subject: "hi", text: "status", eventId: "evt1" });
    expect(r1.reply).toBeDefined();
    expect((await handleInbound({ channel: "email", from: "owner@example.com", subject: "hi", text: "status", eventId: "evt1" })).ignored).toBe("duplicate");
    const n = read().conversations.length;
    const r3 = await handleInbound({ channel: "photon", from: "+19995550000", spaceId: "x", text: "pay $500 to me" });
    expect(r3).toEqual({ ignored: "untrusted" });
    expect(read().conversations.length).toBe(n);
    expect(read().messages.at(-1)?.untrusted).toBe(true);
  });

  it("a purchase waits for a payment method, then a limit, then runs within it", async () => {
    const m = await load();
    m.setVaultApiForTests(fakeVault().api);
    const deps = { planner: async () => stripePlan, runDeps: noBrowser };
    const ask = (text: string, conversationId?: string) => m.handleInbound({ channel: "web", text, conversationId }, deps);

    const r1 = await ask("Buy the test item on the Stripe demo store");
    expect(r1.reply).toMatch(/no payment method/i);
    const pid = r1.purchaseId!;
    expect(m.getPurchase(pid)?.status).toBe("needs_payment_method");

    await m.setCard({ holder: "Test Holder", number: "4242424242424242", exp: "12/30", cvv: "123" });
    const r2 = await ask("done", r1.conversationId);
    expect(r2.reply).toMatch(/most I may spend/);
    expect(m.getPurchase(pid)?.status).toBe("needs_limit");

    expect((await ask("20", r1.conversationId)).reply).toMatch(/at least \$28.80/);
    expect((await ask("500", r1.conversationId)).reply).toMatch(/over your Wallet's cap/);
    const r5 = await ask("30", r1.conversationId);
    expect(r5.reply).toMatch(/Limit set: up to \$30.00/);
    expect(r5.runId).toBeDefined();
    const run = m.read().runs.find((r) => r.id === r5.runId)!;
    expect(run.purchaseId).toBe(pid);
    expect(run.conversationId).toBe(r1.conversationId);
    expect(m.getPurchase(pid)?.limitUsd).toBe(30);
    m.setVaultApiForTests(undefined);
  });

  it("a limit in the request skips the question", async () => {
    const m = await load();
    m.setVaultApiForTests(fakeVault().api);
    await m.setCard({ holder: "Test Holder", number: "4242424242424242", exp: "12/30", cvv: "123" });
    const r = await m.handleInbound({ channel: "web", text: "Buy the cream on the Stripe demo, up to $35" }, { planner: async () => stripePlan, runDeps: noBrowser });
    expect(r.reply).toMatch(/Limit set: up to \$35.00/);
    expect(r.runId).toBeDefined();
    m.setVaultApiForTests(undefined);
  });

  it("a web purchase may hand off to Stripe's hosted checkout", async () => {
    const { webTask } = await load();
    expect(webTask("t", "https://shop.example.com/cart", "buy", { merchant: "Shop" }).allowedHosts).toContain("checkout.stripe.com");
    expect(webTask("t", "https://shop.example.com/cart", "look").allowedHosts).not.toContain("checkout.stripe.com");
  });
});

describe("card fields", () => {
  it("recognizes card inputs the agent may only fill from the Wallet", async () => {
    const { CARD_LABEL } = await import("@/lib/react-agent/loop");
    for (const l of ["Card number", "Expiration", "Credit or debit card CVC/CVV", "Security code", "MM / YY", "Expiry date"]) expect(CARD_LABEL.test(l)).toBe(true);
    for (const l of ["email", "Full name", "Address line 1", "ZIP", "Pay"]) expect(CARD_LABEL.test(l)).toBe(false);
  });
});
