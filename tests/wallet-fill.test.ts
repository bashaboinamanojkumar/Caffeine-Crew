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
  it("shows what it filled, next to the field", async () => {
    const { runReactLoop } = await import("@/lib/react-agent/loop");
    const fill = vi.fn(async () => ({ success: true, message: "Filled card_number from the Wallet." }));
    const s = scripted([wf("I5", "card_number"), { tool: "observe", input: {} }]);
    await runReactLoop({ runId: "run_wf1", task: "buy the cream", browser: stripeLike(), brain: s.brain, wallet: { loginHosts: [], canPay: true, fill } });

    const afterObserve = s.seen[2];
    expect(afterObserve.page!.elements).toContain("I5 | input | Card number | filled from Wallet: card_number");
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

  it("types the Wallet's value when the model fills a card field itself", async () => {
    const { runReactLoop } = await import("@/lib/react-agent/loop");
    const fill = vi.fn(async () => ({ success: true }));
    const s = scripted([{ tool: "fill", input: { target: "I6", value: "12/34" } }, { tool: "fill", input: { target: "I7", value: "123" } }]);
    await runReactLoop({ runId: "run_wf3", task: "buy the cream", browser: stripeLike(), brain: s.brain, wallet: { loginHosts: [], canPay: true, fill } });
    expect(fill.mock.calls).toEqual([["I6", "card_expiration"], ["I7", "card_cvv"]]);
    expect(result(s.seen[1]).message).toMatch(/typed card_expiration from the Wallet instead of your value/);
  });

  it("follows filled card fields when the form renumbers them", async () => {
    const { runReactLoop } = await import("@/lib/react-agent/loop");
    const fill = vi.fn(async () => ({ success: true }));
    let grown = false;
    const page = (): PageState =>
      grown
        ? { ...checkout(), elements: ["I4 | input | Address line 1", "I5 | input | Address line 2 (optional)", "I9 | input | Card number", "I10 | input | Expiration", "I11 | input | CVC", "B21 | button | Pay $28.80"] }
        : checkout();
    const browser: Browser = { ...stripeLike(), observe: async () => page(), labelFor: async (t) => page().elements!.find((l) => l.startsWith(`${t} |`))?.split(" | ")[2] };
    const s = scripted([
      wf("I5", "card_number"),
      wf("I6", "card_expiration"),
      wf("I7", "card_cvv"),
      () => {
        grown = true;
        return { tool: "observe", input: {} };
      },
      { tool: "fill", input: { target: "I4", value: "1 Main St" } },
      { tool: "click", input: { target: "B21" } },
    ]);
    await runReactLoop({ runId: "run_renum", task: "buy the cream", browser, brain: s.brain, wallet: { loginHosts: [], canPay: true, fill } });
    expect(s.seen[4].page!.elements).toContain("I9 | input | Card number | filled from Wallet: card_number");
    expect(s.seen[4].page!.elements).toContain("I11 | input | CVC | filled from Wallet: card_cvv");
    // I5 is another field now.
    expect(s.seen[4].page!.elements).toContain("I5 | input | Address line 2 (optional) | not filled by you");
    // Nothing left empty: the click goes on to the approval gate.
    expect(result(s.seen[6]).message).toMatch(/Call request_approval first/);
  });

  it("doesn't click Pay under a dialog, and keeps the approval for later", async () => {
    const { runReactLoop } = await import("@/lib/react-agent/loop");
    const { update, read, now } = await import("@/lib/store");
    update((db) => void db.approvals.push({ id: "apr_1", runId: "run_over", action: "buy", payee: "Pure Glow", amountUsd: 28.8, reason: "x", status: "approved", createdAt: now() }));
    const click = vi.fn(async () => ({ success: true }));
    const pressKey = vi.fn(async () => ({ success: true }));
    const browser: Browser = { ...stripeLike(), observe: async () => ({ ...checkout(), overlay: { text: "Choose a demo", buttons: ["View demo"] } }), click, pressKey };
    const s = scripted([{ tool: "click", input: { target: "B21" } }, { tool: "press_key", input: { key: "Escape" } }]);
    await runReactLoop({ runId: "run_over", task: "buy the cream", browser, brain: s.brain });
    expect(result(s.seen[1]).message).toMatch(/A dialog lies over the page \("Choose a demo"\)/);
    expect(click).not.toHaveBeenCalled();
    expect(pressKey).toHaveBeenCalledWith("Escape");
    expect(read().approvals[0].used).toBeFalsy();
  });

  it("says the site isn't taking the payment after two Pay clicks it ignored", async () => {
    const { runReactLoop } = await import("@/lib/react-agent/loop");
    const { update, now } = await import("@/lib/store");
    const approve = (id: string) => update((db) => void db.approvals.push({ id, runId: "run_dead", action: "buy", payee: "Pure Glow", amountUsd: 28.8, reason: "x", status: "approved", createdAt: now() }));
    const pay: Decision = { tool: "click", input: { target: "B21" } };
    const s = scripted([() => (approve("apr_d1"), pay), () => (approve("apr_d2"), pay)]);
    await runReactLoop({ runId: "run_dead", task: "buy the cream", browser: stripeLike(), brain: s.brain, waits: { commitSettleMs: 0 } });
    expect(result(s.seen[1]).message).toMatch(/doesn't confirm a payment yet/);
    expect(result(s.seen[2]).message).toMatch(/2 payment clicks the site didn't react to.*finish with success=false/);
  });

  it("answers a made-up card selector at once, with the ids that are there", async () => {
    const { runReactLoop } = await import("@/lib/react-agent/loop");
    const fill = vi.fn(async () => ({ success: true }));
    const s = scripted([wf('input[autocomplete="cc-number"]', "card_number")]);
    await runReactLoop({ runId: "run_made", task: "buy the cream", browser: stripeLike(), brain: s.brain, wallet: { loginHosts: [], canPay: true, fill } });
    expect(result(s.seen[1]).message).toMatch(/No field matches .*I5 \(Card number\), I6 \(Expiration\), I7 \(CVC\)/);
    expect(fill).not.toHaveBeenCalled();
  });

  it("won't type the CVC into the expiry box, and looks again after each card field", async () => {
    const { runReactLoop } = await import("@/lib/react-agent/loop");
    const fill = vi.fn(async () => ({ success: true }));
    let number = false;
    const page = (): PageState => ({ ...checkout(), elements: number ? ["I5 | input | Card number", "I6 | input | Expiration", "I7 | input | CVC"] : ["I5 | input | Card number", "I6 | input | Expiration"] });
    const browser: Browser = { ...stripeLike(), observe: async () => page(), labelFor: async (t) => page().elements!.find((l) => l.startsWith(`${t} |`))?.split(" | ")[2] };
    const s = scripted([
      () => {
        number = true;
        return wf("I5", "card_number");
      },
      wf("I6", "card_cvv"),
    ]);
    await runReactLoop({ runId: "run_unfold", task: "buy the cream", browser, brain: s.brain, wallet: { loginHosts: [], canPay: true, fill } });
    expect(s.seen[1].page!.elements).toContain("I7 | input | CVC | not filled by you");
    expect(result(s.seen[2]).message).toMatch(/I6 is "Expiration", not the field for card_cvv/);
    expect(fill).toHaveBeenCalledTimes(1);
  });

  it("doesn't report help text that was on the page all along as an error", async () => {
    const { runReactLoop } = await import("@/lib/react-agent/loop");
    let text = "Authentication required: test card";
    const browser: Browser = { ...stripeLike(), observe: async () => ({ ...checkout(), text }) };
    const look: Decision = { tool: "observe", input: {} };
    const s = scripted([look, () => ((text += "\nYour card number is incomplete."), look)]);
    await runReactLoop({ runId: "run_help", task: "buy the cream", browser, brain: s.brain });
    expect(result(s.seen[1]).problems).toBeUndefined();
    expect(result(s.seen[2]).problems).toEqual(["Your card number is incomplete."]);
  });

  it("shows the new total when an approval was asked for the old one", async () => {
    const { runReactLoop } = await import("@/lib/react-agent/loop");
    let total = "$28.80";
    const browser: Browser = {
      ...stripeLike(),
      observe: async () => ({ ...checkout(), text: `Pure Glow Cream ${total}`, elements: ["I7 | input | ZIP"] }),
      labelFor: async () => "ZIP",
      fill: async () => ((total = "$31.36"), { success: true }),
      pageText: async () => `Pure Glow Cream ${total}`,
    };
    const s = scripted([{ tool: "fill", input: { target: "I7", value: "10001" } }, { tool: "request_approval", input: { action: "buy", payee: "Pure Glow", amountUsd: 28.8, reason: "x" } }]);
    await runReactLoop({ runId: "run_tax", task: "buy the cream", browser, brain: s.brain });
    expect(s.seen[1].page!.text).toContain("$28.80");
    expect(result(s.seen[2]).approved).toBe(false);
    expect(s.seen[2].page!.text).toContain("$31.36");
  });

  it("notes plain values next to their field too, and masks secrets", async () => {
    const { runReactLoop } = await import("@/lib/react-agent/loop");
    const { putSecret } = await import("@/lib/react-agent/secrets");
    putSecret("run_typed", "ask.code", "998877");
    const page = (): PageState => ({ ...checkout(), elements: ["I1 | input | email", "I2 | input | Code"] });
    const browser: Browser = { ...stripeLike(), observe: async () => page(), labelFor: async (t) => page().elements!.find((l) => l.startsWith(`${t} |`))?.split(" | ")[2] };
    const s = scripted([{ tool: "fill", input: { target: "I1", value: "a@example.com" } }, { tool: "fill", input: { target: "I2", value: "{{secret:ask.code}}" } }, { tool: "observe", input: {} }]);
    await runReactLoop({ runId: "run_typed", task: "sign up", browser, brain: s.brain });
    expect(s.seen[3].page!.elements).toEqual(["I1 | input | email | you typed: a@example.com", "I2 | input | Code | you typed: ••••"]);
  });

  it("won't type a card value into a field that's now the phone box", async () => {
    const { runReactLoop } = await import("@/lib/react-agent/loop");
    const fill = vi.fn(async () => ({ success: true }));
    const page = (): PageState => ({ ...checkout(), elements: [...checkout().elements!, "I9 | input | Phone number"] });
    const browser: Browser = { ...stripeLike(), observe: async () => page(), labelFor: async (t) => page().elements!.find((l) => l.startsWith(`${t} |`))?.split(" | ")[2] };
    const s = scripted([wf("I9", "card_number")]);
    await runReactLoop({ runId: "run_phone", task: "buy the cream", browser, brain: s.brain, wallet: { loginHosts: [], canPay: true, fill } });
    expect(result(s.seen[1]).message).toMatch(/I9 is "Phone number", not the field for card_number/);
    expect(fill).not.toHaveBeenCalled();
  });
});

describe("page view", () => {
  it("keeps selectors whole when a short secret appears inside one", async () => {
    const { runReactLoop } = await import("@/lib/react-agent/loop");
    const { putSecret } = await import("@/lib/react-agent/secrets");
    putSecret("run_sel", "ask.username", "user");
    const page: PageState = { url: "https://bank.example/register", title: "Register", text: "Sign up", fields: [{ selector: "#customer\\.username", label: "Username", value: "", kind: "input" } as never] };
    const browser = { ...stripeLike(), observe: async () => page };
    const s = scripted([{ tool: "observe", input: {} }]);
    await runReactLoop({ runId: "run_sel", task: "register", browser, brain: s.brain });
    expect(s.seen[1].page!.fields[0].selector).toBe("#customer\\.username");
  });
});

describe("Notte browser", () => {
  it("drops frame URLs and pasted dropdowns from the page text, and keeps the rest", async () => {
    const { condense } = await import("@/lib/react-agent/notte-browser");
    const text = "Pay\nIFRAME https://js.example.com/v3/frame.html?key=abc:\n\n\nAustraliaBelgiumBrazilBulgariaCanadaChinaCyprusDenmarkEstoniaFinland\nYour card number is incomplete.\nPure Glow Cream by MacKenzie";
    expect(condense(text)).toBe("Pay\n\nAustraliaBelgiumBrazilBulgariaCanadaChin... (a long list of options)\nYour card number is incomplete.\nPure Glow Cream by MacKenzie");
  });

  it("uses the first visible match when a selector matches several elements", async () => {
    const calls: Array<Record<string, unknown>> = [];
    vi.doMock("@/lib/notte", () => ({
      notte: () => ({
        sessions: {
          execute: async (_id: string, a: Record<string, unknown>) => {
            calls.push(a);
            return String(a.selector).includes("nth=0") ? { success: true, message: "Clicked" } : { success: false, message: 'locator("a") matched 2 elements' };
          },
        },
      }),
      stopSession: async () => {},
    }));
    const { NotteBrowser } = await import("@/lib/react-agent/notte-browser");
    const r = await new NotteBrowser("s1").click('a[href="/gym/bank/billpay"]');
    expect(r.success).toBe(true);
    expect(calls.map((c) => c.selector)).toEqual(['a[href="/gym/bank/billpay"]', 'a[href="/gym/bank/billpay"] >> visible=true >> nth=0']);
    vi.doUnmock("@/lib/notte");
  });
});

describe("pageConfirms", () => {
  it("accepts a confirmation page that shows the paid amount", async () => {
    const { pageConfirms } = await import("@/lib/react-agent/start");
    expect(pageConfirms("Bill Payment Complete. Bay Power & Light $42.50. Transaction ID TX-104228", [42.5])).toBe(true);
    expect(pageConfirms("Thanks for your order! Pure Glow Cream $28.80", [28.8])).toBe(true);
  });
  it("rejects the checkout form, and a confirmation for another amount", async () => {
    const { pageConfirms } = await import("@/lib/react-agent/start");
    expect(pageConfirms("Pure Glow Cream $28.80 Email Card number Pay", [28.8])).toBe(false);
    expect(pageConfirms("Transaction ID TX-1 for $142.50", [42.5])).toBe(false);
  });
});

describe("pageConfirms, unpaid form", () => {
  it("doesn't take a receipt note on the form as a confirmation", async () => {
    const { pageConfirms } = await import("@/lib/react-agent/start");
    expect(pageConfirms("Pay $28.80. We'll email your receipt to you. Paid with Visa", [28.8])).toBe(false);
  });
});

describe("pageProblems", () => {
  it("picks the form's error lines", async () => {
    const { pageProblems } = await import("@/lib/react-agent/confirm");
    expect(pageProblems("Pure Glow Cream\n$28.80\nYour card number is incomplete.\nZIP\nRequired\nPay")).toEqual(["Your card number is incomplete.", "Required"]);
  });
});
