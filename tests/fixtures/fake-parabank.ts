// A tiny in-memory ParaBank for the ReAct loop tests: login, register, an optional OTP step,
// an optional CAPTCHA wall, Bill Pay and its confirmation page. No network.
import type { ActionResult, Browser, Field, PageState } from "@/lib/react-agent/browser";

type Page = "login" | "register" | "otp" | "overview" | "billpay" | "done" | "captcha" | "error";

const F = (selector: string, label: string, inputType = "text"): Field => ({ selector, kind: "input", inputType, label, value: "" });
const B = (selector: string, label: string): Field => ({ selector, kind: "button", label, value: "" });

const FIELDS: Record<Page, Field[]> = {
  login: [F('input[name="username"]', "Username"), F('input[name="password"]', "Password", "password"), B('input[value="Log In"]', "Log In"), B('a[href="register.htm"]', "Register")],
  register: [
    F("#firstName", "First Name:"), F("#lastName", "Last Name:"), F("#address", "Address:"), F("#city", "City:"), F("#state", "State:"),
    F("#zip", "Zip Code:"), F("#phone", "Phone #:"), F("#ssn", "SSN:"), F("#username", "Username:"),
    F("#password", "Password:", "password"), F("#repeatedPassword", "Confirm:", "password"), B('input[value="Register"]', "Register"),
  ],
  otp: [F("#otp", "Enter the verification code we sent you"), B("#verify", "Verify")],
  overview: [B('a[href="billpay.htm"]', "Bill Pay")],
  billpay: [
    F('input[name="payee.name"]', "Payee Name:"), F('input[name="payee.accountNumber"]', "Account #:"), F('input[name="verifyAccount"]', "Verify Account #:"),
    F('input[name="amount"]', "Amount: $"), { selector: 'select[name="fromAccountId"]', kind: "select", label: "From account #:", value: "options: 13344" },
    B('input[value="Send Payment"]', "Send Payment"),
  ],
  done: [],
  captcha: [],
  error: [],
};

export class FakeParaBank implements Browser {
  page: Page = "login";
  loggedIn = false;
  users = new Map<string, string>([["john", "demo"]]);
  values: Record<string, string> = {};
  /** Every value the browser received, so a test can check the real password reached the page. */
  typed: Array<{ target: string; value: string }> = [];
  clicks: string[] = [];
  payments: Array<{ payee: string; amount: string }> = [];
  otpRequired = false;
  otpCode = "424242";
  /** While true, every page is a CAPTCHA wall until a human calls solveCaptcha(). */
  captcha = false;
  closed = false;
  message = "";
  saved = 0;

  solveCaptcha() {
    this.captcha = false;
  }

  private act(): ActionResult {
    if (this.closed) throw new Error("Session closed.");
    return { success: true };
  }

  async observe(): Promise<PageState> {
    if (this.closed) throw new Error("Session closed.");
    if (this.captcha)
      return { url: "https://parabank.parasoft.com/cdn-cgi/challenge", title: "Just a moment...", text: "Verify you are human by completing the action below.", fields: [], captchaMarkers: ["Cloudflare Turnstile"] };
    const fields = FIELDS[this.page].map((f) => ({ ...f, value: f.inputType === "password" ? "" : (this.values[f.selector] ?? f.value) }));
    const text: Record<Page, string> = {
      login: `Customer Login ${this.message}`,
      register: `Signing up is easy! ${this.message}`,
      otp: "Two-step verification. Enter the code we sent to your phone.",
      overview: "Accounts Overview. Welcome Demo Tester. 13344 $515.50",
      billpay: "Bill Payment Service. Enter payee information below.",
      done: `Bill Payment Complete. Bill Payment to ${this.payments.at(-1)?.payee} in the amount of $${this.payments.at(-1)?.amount} from account 13344 was successful.`,
      captcha: "",
      error: "Error! An internal error has occurred and has been logged.",
    };
    return { url: `https://parabank.parasoft.com/parabank/${this.page}.htm`, title: `ParaBank | ${this.page}`, text: text[this.page], fields, screenshot: { base64: "AAAA", mediaType: "image/png" } };
  }

  async goto(url: string) {
    const r = this.act();
    this.values = {};
    this.message = "";
    if (url.includes("register")) this.page = "register";
    else if (url.includes("billpay")) this.page = this.loggedIn ? "billpay" : "login";
    else this.page = this.loggedIn ? "overview" : "login";
    return r;
  }

  private field(target: string) {
    return FIELDS[this.page].find((f) => f.selector === target);
  }

  async fill(target: string, value: string) {
    const r = this.act();
    if (!this.field(target)) return { success: false, message: `No field ${target}` };
    this.values[target] = value;
    this.typed.push({ target, value });
    return { ...r, message: `Filled ${target} with ${value}` }; // like some real APIs, echoes the value back
  }

  async select(target: string, option: string) {
    const r = this.act();
    this.values[target] = option;
    return r;
  }

  async click(target: string) {
    const r = this.act();
    this.clicks.push(target);
    const v = this.values;
    if (this.page === "login" && target === 'input[value="Log In"]') {
      if (this.users.get(v['input[name="username"]']) === v['input[name="password"]']) {
        this.loggedIn = !this.otpRequired;
        this.page = this.otpRequired ? "otp" : "overview";
      } else this.message = "The username and password could not be verified.";
    } else if (this.page === "login" && target === 'a[href="register.htm"]') this.page = "register";
    else if (this.page === "otp" && target === "#verify") {
      if (v["#otp"] === this.otpCode) {
        this.loggedIn = true;
        this.page = "overview";
      }
    } else if (this.page === "register" && target === 'input[value="Register"]') {
      if (this.users.has(v["#username"])) this.message = "This username already exists.";
      else {
        this.users.set(v["#username"], v["#password"]);
        this.loggedIn = true;
        this.page = "overview";
      }
    } else if (this.page === "overview" && target === 'a[href="billpay.htm"]') this.page = "billpay";
    else if (this.page === "billpay" && target === 'input[value="Send Payment"]') {
      this.payments.push({ payee: v['input[name="payee.name"]'], amount: v['input[name="amount"]'] });
      this.page = "done";
    }
    this.values = this.page === "billpay" || this.page === "register" || this.page === "login" ? this.values : {};
    return r;
  }

  async labelFor(target: string) {
    return this.field(target)?.label;
  }
  async inputTypeFor(target: string) {
    return this.field(target)?.inputType;
  }
  async pageText() {
    const p = await this.observe();
    return `${p.text}\n${Object.entries(this.values)
      .filter(([k]) => this.field(k)?.inputType !== "password")
      .map(([, v]) => v)
      .join("\n")}`;
  }
  async saveLogin() {
    this.saved++;
  }
  async close() {
    this.closed = true;
  }
}
