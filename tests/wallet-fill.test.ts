// Wallet card fills on a Stripe-like checkout: the card fields are in a frame, so the model never sees
// their values. It must still know what it filled, never retype it, and never click Pay with half a card.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BrainContext, Decision } from "@/lib/react-agent/loop";
import type { Browser, PageState } from "@/lib/react-agent/browser";

beforeEach(() => {
  vi.resetModules();
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "wf-"));
  process.env.PHOTON_MOCK = "1";
  process.env.PRIMITIVE_MOCK = "1";
  process.env.TRACEROOT_API_KEY = "";
  process.env.NOTTE_API_KEY = "";
});

const checkout = (): PageState => ({
  url: "https://checkout.stripe.dev/checkout",
  title: "Checkout",
  text: "Pure Glow Cream $28.80",
  fields: [],
  elements: ["I5 | input | Card number", "I6 | input | Expiration", "I7 | input | CVC", "B21 | button | Pay $28.80"],
});
const stripeLike = (): Browser => ({
  observe: async () => checkout(),
  goto: async () => ({ success: true }),
  fill: async () => ({ success: true }),
  select: async () => ({ success: true }),
  click: async () => ({ success: true }),
  labelFor: async (t) => checkout().elements!.find((l) => l.startsWith(`${t} |`))?.split(" | ")[2],
  inputTypeFor: async () => undefined,
  pageText: async () => "Pure Glow Cream $28.80 Pay $28.80",
  close: async () => {},
});

type Step = Decision | ((ctx: BrainContext) => Decision);
function scripted(steps: Step[]) {
  const seen: BrainContext[] = [];
  let i = 0;
  return {
    seen,
    brain: {
      async decide(ctx: BrainContext): Promise<Decision> {
        seen.push(JSON.parse(JSON.stringify(ctx)));
        const s = steps[i++];
        if (!s) return { tool: "finish", input: { success: false, summary: "script ended" } };
        return typeof s === "function" ? s(ctx) : s;
      },
    },
  };
}
const result = (ctx: BrainContext, back = 1) => ctx.turns.at(-back)?.result as Record<string, any>;
const wf = (target: string, field: string): Decision => ({ tool: "fill_from_wallet", input: { target, field } });

describe("Wallet card fills", () => {
  it("shows what it filled and doesn't retype it", async () => {
    const { runReactLoop } = await import("@/lib/react-agent/loop");
    const fill = vi.fn(async () => ({ success: true, message: "Filled card_number from the Wallet." }));
    const s = scripted([wf("I5", "card_number"), { tool: "observe", input: {} }, wf("I5", "card_number")]);
    await runReactLoop({ runId: "run_wf1", task: "buy the cream", browser: stripeLike(), brain: s.brain, wallet: { loginHosts: [], canPay: true, fill } });

    const afterObserve = s.seen[2];
    expect(afterObserve.page!.text).toMatch(/Already filled from the Wallet on this page: card_number in I5/);
    expect(afterObserve.page!.elements).toContain("I5 | input | Card number | filled from Wallet: card_number");
    expect(result(s.seen[3]).message).toMatch(/already in I5/);
    expect(fill).toHaveBeenCalledTimes(1);
  });

  it("won't click Pay until number, expiry and CVC are all in", async () => {
    const { runReactLoop } = await import("@/lib/react-agent/loop");
    const fill = vi.fn(async () => ({ success: true }));
    const click: Decision = { tool: "click", input: { target: "B21" } };
    const s = scripted([wf("I5", "card_number"), click, wf("I6", "card_expiration"), wf("I7", "card_cvv"), click]);
    await runReactLoop({ runId: "run_wf2", task: "buy the cream", browser: stripeLike(), brain: s.brain, wallet: { loginHosts: [], canPay: true, fill } });

    expect(result(s.seen[2]).message).toMatch(/card isn't complete yet. Fill card_expiration and card_cvv/);
    // With the card complete, the next gate is the approval, as before.
    expect(result(s.seen[5]).message).toMatch(/Call request_approval first/);
  });
});
