import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Isolated store + mocked channels for each test.
beforeEach(() => {
  vi.resetModules();
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hb-"));
  process.env.MAX_PER_PAYMENT_USD = "100";
  process.env.MAX_DAILY_USD = "120";
  process.env.PHOTON_MOCK = "1";
  process.env.PRIMITIVE_MOCK = "1";
});

const load = async () => ({ ...(await import("@/lib/trust/approvals")), ...(await import("@/lib/store")) });

describe("approvals", () => {
  it("denies over-limit requests without asking anyone", async () => {
    const { requestApproval } = await load();
    const a = await requestApproval({ runId: "r1", action: "bill payment", payee: "X", amountUsd: 500, reason: "" }, { waitMs: 50 });
    expect(a.status).toBe("denied");
    expect(a.decidedBy).toMatch(/per-payment limit/);
  });

  it("waits for a human, then the approval can be used exactly once", async () => {
    const { requestApproval, decide, consumeApproval, read } = await load();
    const pending = requestApproval({ runId: "r2", action: "bill payment", payee: "X", amountUsd: 40, reason: "" }, { waitMs: 5000, pollMs: 20 });
    await new Promise((r) => setTimeout(r, 100));
    const id = read().approvals[0].id;
    decide(id.slice(-6), true, "test");
    expect((await pending).status).toBe("approved");
    expect(consumeApproval("r2")?.id).toBe(id);
    expect(consumeApproval("r2")).toBeUndefined();
  });

  it("expires when nobody answers", async () => {
    const { requestApproval } = await load();
    const a = await requestApproval({ runId: "r3", action: "x", payee: "X", amountUsd: 1, reason: "" }, { waitMs: 60, pollMs: 20 });
    expect(a.status).toBe("expired");
  });

  it("counts used approvals against the daily limit", async () => {
    const { requestApproval, decide, consumeApproval, read } = await load();
    const p = requestApproval({ runId: "r4", action: "x", payee: "X", amountUsd: 90, reason: "" }, { waitMs: 5000, pollMs: 20 });
    await new Promise((r) => setTimeout(r, 100));
    decide(read().approvals[0].id, true, "test");
    await p;
    consumeApproval("r4");
    const second = await requestApproval({ runId: "r5", action: "x", payee: "X", amountUsd: 40, reason: "" }, { waitMs: 50 });
    expect(second.status).toBe("denied");
    expect(second.decidedBy).toMatch(/daily limit/);
  });

  it("refuses a second payment for an invoice that already had one submitted", async () => {
    const { requestApproval, decide, consumeApproval, read } = await load();
    const p = requestApproval({ runId: "r6", action: "x", payee: "X", amountUsd: 42.5, reason: "", invoiceId: "inv-1" }, { waitMs: 5000, pollMs: 20 });
    await new Promise((r) => setTimeout(r, 50));
    decide(read().approvals[0].id, true, "test");
    expect((await p).status).toBe("approved");
    consumeApproval("r6");
    const again = await requestApproval({ runId: "r7", action: "x", payee: "X", amountUsd: 42.5, reason: "", invoiceId: "inv-1" }, { waitMs: 50 });
    expect(again.status).toBe("denied");
    expect(again.decidedBy).toMatch(/inv-1 already had a payment/);
    // A different bill is still allowed to ask.
    const other = await requestApproval({ runId: "r8", action: "x", payee: "X", amountUsd: 42.5, reason: "", invoiceId: "inv-2" }, { waitMs: 50, pollMs: 20 });
    expect(other.status).toBe("expired");
  });

  it("does not count an approval that was never used on a click", async () => {
    const { requestApproval, decide, read } = await load();
    const p = requestApproval({ runId: "r9", action: "x", payee: "X", amountUsd: 10, reason: "", invoiceId: "inv-3" }, { waitMs: 5000, pollMs: 20 });
    await new Promise((r) => setTimeout(r, 50));
    decide(read().approvals[0].id, true, "test");
    await p;
    const again = await requestApproval({ runId: "r10", action: "x", payee: "X", amountUsd: 10, reason: "", invoiceId: "inv-3" }, { waitMs: 50, pollMs: 20 });
    expect(again.status).toBe("expired");
  });
});
