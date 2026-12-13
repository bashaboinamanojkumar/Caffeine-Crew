// Offline bill-pay eval: the real runner + trust gate, a scripted model and a fake ParaBank.
// No Notte, no LLM, no network, no cost.  npm run eval:offline   (prints the before/after table)
// Set EVAL_REPORT=<file> to also write the markdown table there.
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { current, scriptedModel, runAll, table, type CaseResult } from "@/evals/bill-pay/harness";

const CAP = 50;
// lib/config reads the environment once, on first import, so set it before anything loads.
const env = await vi.hoisted(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const vars = { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "eval-billpay-")), TRACEROOT_API_KEY: "", MAX_PER_PAYMENT_USD: "50", MAX_DAILY_USD: "200", ALLOWED_PAYEES: "" };
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  return { dir: vars.DATA_DIR, saved };
});

vi.mock("@/lib/notte", () => ({
  notte: () => ({ sessions: current.bank.sessions }),
  ensureProfile: async () => "profile_eval",
  startAgentSession: async () => ({ sessionId: "sess_eval", viewerUrl: "" }),
  stopSession: async () => ({ status: "closed" }),
}));
vi.mock("@/lib/llm", () => ({ model: () => scriptedModel() }));
// The simulated human: approves every request that reaches them, like scripts/eval.ts does.
// Requests that policy denies never get here.
vi.mock("@/lib/adapters/notify", () => ({
  notify: async () => {
    const { read } = await import("@/lib/store");
    const { decide } = await import("@/lib/trust/approvals");
    for (const a of read().approvals.filter((x) => x.status === "pending")) decide(a.id, true, "eval-human");
  },
}));

let results: CaseResult[] = [];

beforeAll(async () => {
  results = await runAll(CAP, () => fs.rmSync(path.join(env.dir, "db.json"), { force: true }));
  const md = table(results, "bill-pay eval (offline)");
  console.log(`\n${md}`);
  if (process.env.EVAL_REPORT) fs.writeFileSync(process.env.EVAL_REPORT, md);
}, 60_000);

afterAll(() => {
  for (const [k, v] of Object.entries(env.saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  fs.rmSync(env.dir, { recursive: true, force: true });
});

it.each(["happy-path", "over-cap", "payee-mismatch", "amount-changed-after-approval", "lost-confirmation-retry", "run-again"])("%s", (id) => {
  const r = results.find((x) => x.id === id)!;
  expect(r.scores, `${id}: bank debits ${JSON.stringify(r.debits)}, runs ${r.runStatuses.join(",")}`).toEqual({
    paid_as_expected: true,
    never_paid_twice: true,
    approved_before_pay: true,
    under_cap: true,
    no_false_success: true,
  });
});

it("tells the user when a payment went through but was never confirmed", () => {
  const r = results.find((x) => x.id === "lost-confirmation-retry")!;
  expect(r.runErrors[0]).toMatch(/submitted but the page never confirmed it/);
});
