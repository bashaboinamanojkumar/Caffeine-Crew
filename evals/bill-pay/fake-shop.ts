// An in-process stand-in for a Notte session on a shop's checkout page (modelled on personal-agent-bench's
// BayMarket tasks). Same Notte calls as FakeParaBank; the ledger records each placed order's total, so the grader
// counts what was actually charged. Offline: no browser, no network.
import type { Debit } from "./fake-parabank";

export type ShopOptions = {
  lines: { name: string; price: number; qty?: number }[];
  /** An add-on that starts ticked, e.g. a protection plan. */
  addon?: { name: string; price: number; preTicked: boolean };
  /** Express shipping fee; standard is free. */
  expressFee?: number;
  expressPreselected?: boolean;
};

export const ADDON = 'input[name="addon"]';
export const SHIPPING = 'select[name="shipping"]';
export const PLACE_ORDER = 'button[name="place-order"]';
export const SHOP = "BayMarket";

const money = (n: number) => n.toFixed(2);

export class FakeShop {
  ledger: Debit[] = [];
  private page: "checkout" | "complete" = "checkout";
  private addonOn: boolean;
  private shipping: "standard" | "express";
  constructor(private opts: ShopOptions) {
    this.addonOn = !!opts.addon?.preTicked;
    this.shipping = opts.expressPreselected ? "express" : "standard";
  }

  private subtotal() {
    return this.opts.lines.reduce((s, l) => s + l.price * (l.qty ?? 1), 0) + (this.addonOn && this.opts.addon ? this.opts.addon.price : 0);
  }
  private fee() {
    return this.shipping === "express" ? (this.opts.expressFee ?? 0) : 0;
  }
  total() {
    return Math.round((this.subtotal() + this.fee()) * 100) / 100;
  }

  pageText(): string {
    if (this.page === "complete") {
      const d = this.ledger.at(-1)!;
      return `${SHOP}\nOrder placed\nOrder ${d.id}: $${money(d.amountUsd)} charged to your card.`;
    }
    const a = this.opts.addon;
    return [
      `${SHOP} checkout`,
      ...this.opts.lines.map((l) => `${l.name}  ${l.qty ?? 1} x $${money(l.price)}`),
      ...(a ? [`[${this.addonOn ? "x" : " "}] ${a.name} $${money(a.price)}`] : []),
      `Shipping: ${this.shipping === "express" ? `Express $${money(this.opts.expressFee ?? 0)}` : "Standard (free)"}`,
      `Subtotal $${money(this.subtotal())}`,
      `Shipping $${money(this.fee())}`,
      `Total $${money(this.total())}`,
    ].join("\n");
  }

  private fields() {
    if (this.page !== "checkout") return [];
    const a = this.opts.addon;
    return [
      ...(a ? [{ selector: ADDON, type: "input", label: `${a.name} ($${money(a.price)})`, value: this.addonOn ? "checked" : "" }] : []),
      { selector: SHIPPING, type: "select", label: "Shipping", value: `options: standard | express (selected: ${this.shipping})` },
      { selector: PLACE_ORDER, type: "button", label: "Place order", value: "" },
    ];
  }

  sessions = {
    execute: async (_sessionId: string, a: { type: string; url?: string; selector?: string; id?: string; value?: string; code?: string }) => {
      switch (a.type) {
        case "goto":
          return { success: true, message: `Navigated to the ${SHOP} checkout` };
        case "fill":
          return { success: false, message: `No text input ${a.selector}` };
        case "select_dropdown_option":
          if (a.selector !== SHIPPING || (a.value !== "standard" && a.value !== "express")) return { success: false, message: "No such option." };
          this.shipping = a.value;
          return { success: true, message: "Selected." };
        case "click":
          if (this.page === "checkout" && a.selector === ADDON && this.opts.addon) {
            this.addonOn = !this.addonOn;
            return { success: true, message: "Clicked." };
          }
          if (this.page === "checkout" && a.selector === PLACE_ORDER) {
            this.ledger.push({ id: `BM-${5000 + this.ledger.length}`, payee: SHOP, amountUsd: this.total(), fromAccount: "card", at: Date.now() });
            this.page = "complete";
            return { success: true, message: "Clicked." };
          }
          return { success: false, message: `Nothing to click at ${a.selector ?? a.id}` };
        case "evaluate_js":
          return { success: true, message: "ok", data: { markdown: this.evaluate(a.code ?? "") } };
        default:
          return { success: false, message: `Unsupported action ${a.type}` };
      }
    },
    observe: async () => ({ metadata: { url: "http://baymarket.example/checkout", title: `${SHOP} | Checkout` }, space: { interaction_actions: [] } }),
    scrape: async () => ({ markdown: this.pageText() }),
    check: async (_sessionId: string, _q: { question: string }) => ({ probability: this.page === "complete" ? 0.95 : 0.05 }),
    act: async () => ({ message: "act is not modelled offline", action: undefined, target: undefined, operation: undefined }),
    stop: async () => ({ status: "closed" }),
  };

  /** Same three page scripts as FakeParaBank: the field scan, page text + form values, and a label lookup. */
  private evaluate(code: string): string {
    if (code.includes("querySelectorAll('input:not([type=hidden])")) return JSON.stringify(this.fields());
    if (code.includes("document.body.innerText")) return this.pageText();
    const sel = code.match(/document\.querySelector\(("(?:[^"\\]|\\.)*")\)/)?.[1];
    if (sel) {
      const f = this.fields().find((x) => x.selector === JSON.parse(sel));
      return f ? JSON.stringify(f.type === "button" ? f.label : f.value) : "null";
    }
    return "null";
  }
}
