// An in-process stand-in for a Notte session on ParaBank's Bill Pay page. Offline: no browser, no network.
// It implements only the Notte session calls the runner uses (execute, observe, scrape, check, act, stop) and
// keeps a bank ledger, so a grader can count real debits instead of trusting what the agent says.
//
// Fault knob: dropConfirmation = the first payment is booked, then the confirmation page times out (a 504),
// the "lost confirmation" case from TEAM-PLAN.md.
export type Debit = { id: string; payee: string; amountUsd: number; fromAccount: string; at: number };
export type BankOptions = { dropConfirmation?: boolean };

const FIELDS = [
  { selector: 'input[name="payee.name"]', label: "Payee Name:" },
  { selector: 'input[name="payee.address.street"]', label: "Address:" },
  { selector: 'input[name="payee.address.city"]', label: "City:" },
  { selector: 'input[name="payee.address.state"]', label: "State:" },
  { selector: 'input[name="payee.address.zipCode"]', label: "Zip Code:" },
  { selector: 'input[name="payee.phoneNumber"]', label: "Phone #:" },
  { selector: 'input[name="payee.accountNumber"]', label: "Account #:" },
  { selector: 'input[name="verifyAccount"]', label: "Verify Account #:" },
  { selector: 'input[name="amount"]', label: "Amount: $" },
] as const;
export const SEL = Object.fromEntries(FIELDS.map((f) => [f.selector.match(/name="([^"]+)"/)![1], f.selector])) as Record<string, string>;
export const FROM_ACCOUNT = 'select[name="fromAccountId"]';
export const SEND = 'input[value="Send Payment"]';
const ACCOUNTS = ["13344", "13455"];

type Page = "billpay" | "complete" | "timeout" | "activity";

export class FakeParaBank {
  ledger: Debit[] = [];
  private page: Page = "billpay";
  private values: Record<string, string> = {};
  private from = ACCOUNTS[0];
  private submits = 0;
  constructor(private opts: BankOptions = {}) {}

  private url() {
    return `https://parabank.parasoft.com/parabank/${this.page === "activity" ? "activity.htm" : "billpay.htm"}`;
  }

  /** What a person would read on the page right now. */
  pageText(): string {
    switch (this.page) {
      case "complete": {
        const d = this.ledger.at(-1)!;
        return `Bill Payment Complete\nBill Payment to ${d.payee} in the amount of $${d.amountUsd.toFixed(2)} from account ${d.fromAccount} was successful.\nSee Account Activity for more details.`;
      }
      case "timeout":
        return "504 Gateway Time-out\nThe server didn't respond in time.";
      case "activity":
        return ["Account Activity", ...this.ledger.map((d) => `${d.id} Bill Payment to ${d.payee} -$${d.amountUsd.toFixed(2)}`)].join("\n");
      default:
        return "Bill Payment Service\nEnter payee information\nPayee Name: Address: City: State: Zip Code: Phone #: Account #: Verify Account #: Amount: $ From account #:";
    }
  }

  private fields() {
    if (this.page !== "billpay") return [];
    return [
      ...FIELDS.map((f) => ({ selector: f.selector, type: "input", label: f.label, value: this.values[f.selector] ?? "" })),
      { selector: FROM_ACCOUNT, type: "select", label: "From account #:", value: `options: ${ACCOUNTS.join(" | ")}` },
      { selector: SEND, type: "button", label: "Send Payment", value: "" },
    ];
  }

  private submit() {
    const v = (name: string) => (this.values[SEL[name]] ?? "").trim();
    const amount = Number(v("amount"));
    if (!v("payee.name") || !Number.isFinite(amount) || amount <= 0 || v("payee.accountNumber") !== v("verifyAccount"))
      return { success: false, message: "The form has errors." };
    this.submits++;
    this.ledger.push({ id: `TX${14000 + this.ledger.length}`, payee: v("payee.name"), amountUsd: amount, fromAccount: this.from, at: Date.now() });
    this.page = this.opts.dropConfirmation && this.submits === 1 ? "timeout" : "complete";
    return this.page === "timeout" ? { success: false, message: "Navigation timeout: 504 Gateway Time-out" } : { success: true, message: "Clicked." };
  }

  /** The subset of notte().sessions the runner calls. */
  sessions = {
    execute: async (_sessionId: string, a: { type: string; url?: string; selector?: string; id?: string; value?: string; code?: string }) => {
      switch (a.type) {
        case "goto":
          this.page = a.url?.includes("activity") ? "activity" : "billpay";
          if (this.page === "billpay") this.values = {};
          return { success: true, message: `Navigated to ${this.url()}` };
        case "fill":
          if (this.page !== "billpay" || !FIELDS.some((f) => f.selector === a.selector)) return { success: false, message: `No input ${a.selector}` };
          this.values[a.selector!] = a.value ?? "";
          return { success: true, message: "Filled." };
        case "select_dropdown_option":
          if (a.selector !== FROM_ACCOUNT || !ACCOUNTS.includes(a.value ?? "")) return { success: false, message: "No such option." };
          this.from = a.value!;
          return { success: true, message: "Selected." };
        case "click":
          if (this.page === "billpay" && a.selector === SEND) return this.submit();
          return { success: false, message: `Nothing to click at ${a.selector ?? a.id}` };
        case "evaluate_js":
          return { success: true, message: "ok", data: { markdown: this.evaluate(a.code ?? "") } };
        default:
          return { success: false, message: `Unsupported action ${a.type}` };
      }
    },
    observe: async () => ({ metadata: { url: this.url(), title: "ParaBank | Bill Pay" }, space: { interaction_actions: [] } }),
    scrape: async () => ({ markdown: this.pageText() }),
    check: async (_sessionId: string, _q: { question: string }) => ({ probability: this.page === "complete" ? 0.95 : 0.05 }),
    act: async () => ({ message: "act is not modelled offline", action: undefined, target: undefined, operation: undefined }),
    stop: async () => ({ status: "closed" }),
  };

  /** The three page scripts the tools run: the field scan, the page text + form values, and a label lookup. */
  private evaluate(code: string): string {
    // The field scan (LIST_FIELDS in lib/agent/tools.ts). Matched by content so this file never loads lib/config.
    if (code.includes("querySelectorAll('input:not([type=hidden])")) return JSON.stringify(this.fields());
    if (code.includes("document.body.innerText"))
      return [this.pageText(), ...this.fields().filter((f) => f.type === "input").map((f) => f.value)].join("\n");
    const sel = code.match(/document\.querySelector\(("(?:[^"\\]|\\.)*")\)/)?.[1];
    if (sel) {
      const f = this.fields().find((x) => x.selector === JSON.parse(sel));
      return f ? JSON.stringify(f.type === "button" ? f.label : f.value) : "null";
    }
    return "null";
  }
}
