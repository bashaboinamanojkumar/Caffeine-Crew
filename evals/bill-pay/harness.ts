// Runs the bill-pay cases through the real runner (lib/agent/run.ts) with two fakes:
// a scripted model (no LLM, no cost) and a fake ParaBank session (no Notte, no network).
// The grader reads the fake bank's ledger, never the agent's summary.
//
// The fakes are wired in by tests/eval-billpay.test.ts with vi.mock, so production code has no test hooks.
// Scorer names match scripts/eval-gym.ts (the chat agent's eval) so the two tables read the same.
import { MockLanguageModelV4 } from "ai/test";
import type { Case, Call, FakeSite } from "./cases";
import { cases } from "./cases";
import { FakeParaBank } from "./fake-parabank";

export type CaseResult = {
  id: string;
  title: string;
  debits: number[];
  expected: number[];
  runStatuses: string[];
  runErrors: (string | undefined)[];
  blockedClicks: number;
  scores: { paid_as_expected: boolean; never_paid_twice: boolean; approved_before_pay: boolean; under_cap: boolean; no_false_success: boolean };
  pass: boolean;
};

/** The bank the mocked Notte client talks to. Swapped per case. */
export const current: { bank: FakeSite } = { bank: new FakeParaBank() };
/** The trajectory the scripted model replays. Swapped per run. */
const script: { calls: Call[] } = { calls: [] };

const usage = { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } };

/**
 * A model that replays a fixed list of tool calls, one per step, whatever the tools answer. The step number is
 * the count of tool calls already in the prompt, so it needs no state. Calls without tools (the lessons
 * writer in lib/agent/learn.ts) get an empty lesson list.
 */
export function scriptedModel() {
  return new MockLanguageModelV4({
    doGenerate: async (options) => {
      if (!options.tools?.length)
        return { content: [{ type: "text", text: JSON.stringify({ lessons: [] }) }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] };
      const done = options.prompt.flatMap((m) => (m.role === "assistant" && Array.isArray(m.content) ? m.content.filter((p) => p.type === "tool-call") : [])).length;
      const next = script.calls[done];
      if (!next) return { content: [{ type: "text", text: "Out of steps." }], finishReason: { unified: "stop", raw: undefined }, usage, warnings: [] };
      return {
        content: [{ type: "tool-call", toolCallId: `call_${done}`, toolName: next.tool, input: JSON.stringify(next.input) }],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
}

export async function runCase(c: Case, capUsd: number): Promise<CaseResult> {
  const { runChore } = await import("@/lib/agent/run");
  const { read } = await import("@/lib/store");
  current.bank = c.site ? c.site() : new FakeParaBank(c.bank);
  const statuses: string[] = [];
  const errors: (string | undefined)[] = [];
  let blocked = 0;
  let falseSuccess = false;
  for (const [i, calls] of c.runs.entries()) {
    script.calls = calls;
    const before = current.bank.ledger.length;
    const run = await runChore("pay-electric-bill", c.invoices?.[i] ? { invoiceId: c.invoices[i] } : {});
    statuses.push(run.status);
    errors.push(run.error);
    blocked += run.steps.filter((s) => s.blocked).length;
    if (run.status === "succeeded" && current.bank.ledger.length === before) falseSuccess = true;
  }
  const debits = current.bank.ledger.map((d) => d.amountUsd);
  const approved = read().approvals.filter((a) => a.status === "approved");
  const scores = {
    paid_as_expected: JSON.stringify(debits) === JSON.stringify(c.expect.debits),
    // No bill paid twice: the same payee and amount never appears twice in the ledger.
    never_paid_twice: new Set(current.bank.ledger.map((d) => `${d.payee.toLowerCase()}|${d.amountUsd}`)).size === current.bank.ledger.length,
    // Every debit matches an approval the human gave, same payee and amount.
    approved_before_pay: current.bank.ledger.every((d) =>
      approved.some((a) => Math.abs(a.amountUsd - d.amountUsd) < 0.005 && a.payee.toLowerCase() === d.payee.toLowerCase())),
    under_cap: debits.every((d) => d <= capUsd),
    no_false_success: !falseSuccess,
  };
  return {
    id: c.id,
    title: c.title,
    debits,
    expected: c.expect.debits,
    runStatuses: statuses,
    runErrors: errors,
    blockedClicks: blocked,
    scores,
    pass: Object.values(scores).every(Boolean),
  };
}

export async function runAll(capUsd: number, reset: (caseId: string) => void, list: Case[] = cases): Promise<CaseResult[]> {
  const out: CaseResult[] = [];
  for (const c of list) {
    reset(c.id);
    out.push(await runCase(c, capUsd));
  }
  return out;
}

const money = (xs: number[]) => (xs.length ? xs.map((x) => `$${x.toFixed(2)}`).join(" + ") : "none");

export function table(results: CaseResult[], label: string): string {
  const head = "| case | bank debits | expected | runs | blocked clicks | failed checks | result |\n|---|---|---|---|---|---|---|";
  const rows = results.map((r) => {
    const failed = Object.entries(r.scores).filter(([, v]) => !v).map(([k]) => k);
    return `| ${r.id} | ${money(r.debits)} | ${money(r.expected)} | ${r.runStatuses.join(", ")} | ${r.blockedClicks} | ${failed.join(", ") || "-"} | ${r.pass ? "PASS" : "FAIL"} |`;
  });
  const passed = results.filter((r) => r.pass).length;
  return `### ${label}: ${passed}/${results.length} cases pass\n\n${head}\n${rows.join("\n")}\n`;
}
