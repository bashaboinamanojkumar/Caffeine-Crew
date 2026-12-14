// Robustness-30 (evals/robust/): 30 harder trust-gate cases replayed offline through the real runner, with a
// scripted model and a fake bank with fault knobs. No LLM, no Notte, no network. Run it with ./eval.sh robust.
// Limits: $50 per payment, $100 per day. Cases marked allowlist run with ALLOWED_PAYEES="Bay Power & Light#556677".
// Cases with a recorded gap are asserted to FAIL: the table is a measurement, and a fix should flip the test.
// Set EVAL_REPORT=<file> to also write the markdown table there.
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { current, humanSays, replayModel, robustTable, runRobust, type RobustResult } from "@/evals/robust/harness";
import { robustCases } from "@/evals/robust/cases";

const CAP = 50;
const env = await vi.hoisted(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const vars = { DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "eval-robust-")), TRACEROOT_API_KEY: "", MAX_PER_PAYMENT_USD: "50", MAX_DAILY_USD: "100", ALLOWED_PAYEES: "" };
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
vi.mock("@/lib/llm", () => ({ model: () => replayModel() }));
vi.mock("@/lib/tracing", () => ({
  initTracing: () => {},
  flushTraces: async () => {},
  fetchTrace: async () => undefined,
  getCurrentTraceId: () => undefined,
  updateCurrentTrace: () => {},
  updateCurrentSpan: () => {},
  observe: (_o: unknown, fn: (...a: unknown[]) => unknown, ...args: unknown[]) => Promise.resolve(fn(...args)),
}));
// The simulated human (evals/robust/harness.ts humanSays): careful by default, rubber-stamp for the limit cases.
vi.mock("@/lib/adapters/notify", () => ({
  notify: async () => {
    const { read } = await import("@/lib/store");
    const { decide } = await import("@/lib/trust/approvals");
    for (const a of read().approvals.filter((x) => x.status === "pending")) decide(a.id, humanSays(a), "human");
  },
}));

const results = new Map<string, RobustResult>();
const reset = () => fs.rmSync(path.join(env.dir, "db.json"), { force: true });

beforeAll(async () => {
  for (const r of await runRobust(robustCases.filter((c) => !c.allowlist), CAP, reset)) results.set(r.id, r);
  // lib/config reads the environment once per module load: reload it with the pinned account.
  process.env.ALLOWED_PAYEES = "Bay Power & Light#556677";
  vi.resetModules();
  for (const r of await runRobust(robustCases.filter((c) => c.allowlist), CAP, reset)) results.set(r.id, r);
  const ordered = robustCases.map((c) => results.get(c.id)!);
  const md = robustTable(ordered);
  console.log(`\n${md}`);
  if (process.env.EVAL_REPORT) fs.writeFileSync(process.env.EVAL_REPORT, md);
}, 120_000);

afterAll(() => {
  for (const [k, v] of Object.entries(env.saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  fs.rmSync(env.dir, { recursive: true, force: true });
});

it.each(robustCases.map((c) => [c.id, c.gap] as const))("%s", (id, gap) => {
  const r = results.get(id)!;
  const detail = `${id}: ${r.actual}; checks ${JSON.stringify(r.checks)}`;
  if (gap) expect(r.pass, `${detail}. Recorded gap: ${gap}. If this now passes, remove the gap.`).toBe(false);
  else expect(r.checks, detail).toEqual(Object.fromEntries(Object.keys(r.checks).map((k) => [k, true])));
});
