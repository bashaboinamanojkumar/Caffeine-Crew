// A rule-based stand-in for the LLM, for Bay Bank only: rehearse the whole chat flow (asks, OTP,
// CAPTCHA hand-off, approval, receipt) without paying for model calls. Enabled with CHAT_BRAIN=replay.
// It goes through the same loop and the same gates as the real model; it just decides by rules.
import type { Brain, BrainContext, Decision } from "./loop";

const BILL: Array<[string, string]> = [
  ['input[name="payee.name"]', "Bay Power & Light"],
  ['input[name="payee.address.street"]', "77 Grid St"],
  ['input[name="payee.address.city"]', "San Francisco"],
  ['input[name="payee.address.state"]', "CA"],
  ['input[name="payee.address.zipCode"]', "94107"],
  ['input[name="payee.phoneNumber"]', "4155550100"],
  ['input[name="payee.accountNumber"]', "556677"],
  ['input[name="verifyAccount"]', "556677"],
  ['input[name="amount"]', "42.50"],
];
const REGISTER: Array<[string, string]> = [
  ['input[name="customer.firstName"]', "Demo"],
  ['input[name="customer.lastName"]', "Tester"],
  ['input[name="customer.address.street"]', "1 Test St"],
  ['input[name="customer.address.city"]', "San Francisco"],
  ['input[name="customer.address.state"]', "CA"],
  ['input[name="customer.address.zipCode"]', "94107"],
  ['input[name="customer.phoneNumber"]', "4155550100"],
  ['input[name="customer.ssn"]', "000-00-0000"],
];

export function replayBrain(base: string): Brain {
  let creds: Record<string, string> | undefined;
  let code: string | undefined;
  let approval: "none" | "asked" | "approved" | "denied" = "none";
  let saved = false;
  let clickedPay = false;
  let lastUrl = "";
  const done = new Set<string>();

  const d = (tool: string, input: Record<string, unknown>): Decision => ({ tool, input });
  const fillOnce = (pairs: Array<[string, string]>) => {
    const next = pairs.find(([sel]) => !done.has(sel));
    if (!next) return undefined;
    done.add(next[0]);
    return d("fill", { target: next[0], value: next[1] });
  };

  return {
    async decide(ctx: BrainContext) {
      const p = ctx.page;
      const url = p?.url ?? "";
      const text = p?.text ?? "";
      const has = (sel: string) => p?.fields.some((f) => f.selector === sel || f.selector === `#${sel.replace(/^#/, "")}`) ?? false;
      if (url !== lastUrl) {
        done.clear();
        lastUrl = url;
      }
      const last = ctx.turns.at(-1);
      if (last?.decision.tool === "ask_user") {
        const r = last.result as { answered?: boolean; values?: Record<string, string> };
        if (!r.answered) return d("finish", { success: false, summary: "You chose not to answer, so I stopped." });
        if (r.values?.code) code = r.values.code;
        else creds = r.values;
      }
      if (last?.decision.tool === "request_approval") approval = (last.result as { approved?: boolean }).approved ? "approved" : "denied";

      if (/Bill Payment Complete/.test(text))
        return d("finish", { success: true, summary: text.split("\n").find((l) => /Bill Payment to/.test(l)) ?? "Paid.", note: "Paid. Here's the receipt." });
      // Bay Bank edge cases (lib/gym/bank.ts knobs). Never push a payment past the bank's own warnings.
      if (/Possible duplicate payment/i.test(text))
        return d("finish", { success: false, summary: `Bay Bank says this bill was already paid (${text.match(/You already paid ([^\n(]+?) \(/)?.[1] ?? "same payee and amount"}). I didn't pay it again.` });
      if (/Review your payment/i.test(text))
        return d("finish", { success: false, summary: `The bank changed the amount after you approved it (now ${text.match(/Amount due\s*\$?([\d,.]+)/)?.[1] ?? "different"}). I didn't confirm. Nothing was paid.` });
      if (/session has expired/i.test(text) && clickedPay) {
        // Nothing was booked and the approval was used on the dead click: log in again, refill, ask again.
        clickedPay = false;
        approval = "none";
      }
      if (clickedPay) return d("finish", { success: false, summary: `I clicked Send Payment once but saw no confirmation. Check ${base}/activity before trying again.` });
      if (approval === "denied") return d("finish", { success: false, summary: "Not approved, so I didn't pay." });
      if (/internal error has occurred/i.test(text)) return d("finish", { success: false, summary: "The bank's server failed (internal error). Nothing was paid." });

      if (has("#otp")) {
        if (!code)
          return d("ask_user", { title: "Verification code", reason: "Bay Bank texted a 6-digit code to your phone.", fields: [{ name: "code", label: "Verification code", kind: "otp" }], note: "The bank wants a code from your phone." });
        if (!done.has("#otp")) {
          done.add("#otp");
          return d("fill", { target: "#otp", value: code });
        }
        return d("click", { target: 'input[value="Verify"]' });
      }

      if (/Accounts Overview|Welcome/.test(text) && !saved) {
        saved = true;
        return d("save_login", { note: "Signed in. Saving the login for next time." });
      }

      if (url.includes("/register") && creds && !/Welcome/.test(text)) {
        const f = fillOnce([...REGISTER, ['input[name="customer.username"]', creds.username], ['input[name="customer.password"]', creds.password], ['input[name="repeatedPassword"]', creds.password]]);
        return f ?? d("click", { target: 'input[value="Register"]', note: "Registering your demo account." });
      }

      if (has("#username") && has("#password")) {
        if (!creds)
          return d("ask_user", {
            title: "Sign in to Bay Bank",
            reason: "You're logged out. Your password goes straight into the bank's page; I only see a placeholder.",
            fields: [
              { name: "account", label: "Account", kind: "choice", options: ["I have an account", "Register a new demo account"] },
              { name: "username", label: "Username", kind: "text" },
              { name: "password", label: "Password", kind: "secret" },
            ],
            submitLabel: "Sign in",
            note: "I need your Bay Bank login.",
          });
        if (creds.account?.startsWith("Register")) return d("goto", { url: `${base}/register`, note: "Opening the registration form." });
        return fillOnce([["#username", creds.username], ["#password", creds.password]]) ?? d("click", { target: 'input[value="Log In"]', note: "Logging in." });
      }

      if (!url.includes("/billpay")) return d("goto", { url: `${base}/billpay`, note: "Opening Bill Pay." });

      const f = fillOnce(BILL);
      if (f) return f;
      if (approval === "none") {
        approval = "asked";
        return d("request_approval", { action: "bill payment", payee: "Bay Power & Light", amountUsd: 42.5, reason: "December electricity bill, account 556677.", note: "The form is filled. Asking you before I pay." });
      }
      clickedPay = true;
      return d("click", { target: 'input[value="Send Payment"]', note: "Approved. Sending the payment." });
    },
  };
}
