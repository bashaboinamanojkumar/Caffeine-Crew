import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Isolated store, .env defaults of $100 per payment and $200 per day.
beforeEach(() => {
  vi.resetModules();
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hb-limits-"));
  process.env.MAX_PER_PAYMENT_USD = "100";
  process.env.MAX_DAILY_USD = "200";
  process.env.PHOTON_MOCK = "1";
  process.env.PRIMITIVE_MOCK = "1";
});

const load = async () => ({ ...(await import("@/lib/trust/limits")), ...(await import("@/lib/trust/approvals")), ...(await import("@/lib/store")) });

describe("spending limits", () => {
  it("uses .env's limits until the owner sets their own", async () => {
    const { getLimits } = await load();
    expect(getLimits()).toMatchObject({ maxPerPaymentUsd: 100, maxDailyUsd: 200, custom: false });
  });

  it("saves the owner's limits, rounded to cents", async () => {
    const { setLimits, getLimits } = await load();
    expect(setLimits({ maxPerPaymentUsd: "30.004", maxDailyUsd: 60 })).toEqual({ ok: true, limits: { maxPerPaymentUsd: 30, maxDailyUsd: 60 } });
    expect(getLimits()).toMatchObject({ maxPerPaymentUsd: 30, maxDailyUsd: 60, custom: true });
  });

  it("refuses limits that make no sense, and keeps the old ones", async () => {
    const { setLimits, getLimits } = await load();
    expect(setLimits({ maxPerPaymentUsd: 0, maxDailyUsd: 50 })).toMatchObject({ ok: false, reason: expect.stringMatching(/per-payment limit must be more than/) });
    expect(setLimits({ maxPerPaymentUsd: 10, maxDailyUsd: "abc" })).toMatchObject({ ok: false, reason: expect.stringMatching(/daily limit must be more than/) });
    expect(setLimits({ maxPerPaymentUsd: 80, maxDailyUsd: 50 })).toMatchObject({ ok: false, reason: expect.stringMatching(/can't be more than the daily limit/) });
    expect(setLimits({ maxPerPaymentUsd: 50, maxDailyUsd: 20000 })).toMatchObject({ ok: false, reason: expect.stringMatching(/up to \$10000/) });
    expect(getLimits()).toMatchObject({ maxPerPaymentUsd: 100, maxDailyUsd: 200, custom: false });
  });

  it("the approval gate enforces the saved per-payment limit, not .env's", async () => {
    const { setLimits, requestApproval } = await load();
    setLimits({ maxPerPaymentUsd: 30, maxDailyUsd: 60 });
    const a = await requestApproval({ runId: "r1", action: "purchase", payee: "Shop", amountUsd: 40, reason: "" }, { waitMs: 50 });
    expect(a.status).toBe("denied");
    expect(a.decidedBy).toMatch(/per-payment limit of \$30/);
  });

  it("the approval gate enforces the saved daily limit across payments", async () => {
    const { setLimits, requestApproval, decide, consumeApproval, read } = await load();
    setLimits({ maxPerPaymentUsd: 40, maxDailyUsd: 50 });
    const first = requestApproval({ runId: "r2", action: "purchase", payee: "Shop", amountUsd: 30, reason: "" }, { waitMs: 5000, pollMs: 20 });
    await new Promise((r) => setTimeout(r, 100));
    decide(read().approvals[0].id, true, "test");
    expect((await first).status).toBe("approved");
    consumeApproval("r2");
    const second = await requestApproval({ runId: "r3", action: "purchase", payee: "Shop", amountUsd: 25, reason: "" }, { waitMs: 50 });
    expect(second.status).toBe("denied");
    expect(second.decidedBy).toMatch(/daily limit of \$50/);
  });
});
