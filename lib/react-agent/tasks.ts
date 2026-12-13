// What the chat agent can do, in plain English for the model. Two banks, both with fake money:
// - "gym": Bay Bank, our own sandbox served by this app at /gym/bank (lib/gym/bank.ts). The default:
//   deterministic, resettable, and graded by its own ledger.
// - "parabank": ParaBank's public demo (parabank.parasoft.com), shared by everyone and sometimes down.
// Field names are the same on both, so one prompt (and its lessons) fits both.
import { getChore } from "../agent/chores";
import { config } from "../config";

export type ChatTaskId = "pay-bill" | "connect";
export type Target = "gym" | "parabank";
export type ChatTask = { title: string; startUrl: string; task: string; successCheck?: string; allowedHosts: string[]; blockedUrls: RegExp[] };

export const defaultTarget = (): Target => (process.env.CHAT_TARGET === "parabank" ? "parabank" : "gym");
/** Where the gym is served. The agent's cloud browser must reach it, so on a deploy this is the public URL. */
export const gymBase = () => `${(process.env.GYM_URL || config.appUrl).replace(/\/$/, "")}/gym/bank`;

function site(target: Target) {
  if (target === "parabank") {
    const b = "https://parabank.parasoft.com/parabank";
    return { name: "ParaBank", home: `${b}/index.htm`, register: `${b}/register.htm`, billpay: `${b}/billpay.htm`, activity: `${b}/overview.htm`, host: "parabank.parasoft.com" };
  }
  const b = gymBase();
  return { name: "Bay Bank", home: b, register: `${b}/register`, billpay: `${b}/billpay`, activity: `${b}/activity`, host: new URL(b).hostname };
}

function loginSteps(target: Target) {
  const s = site(target);
  return `Signing in (only if the page shows a login form: Username, Password, "Log In"):
- Call ask_user once with: a choice field "account" (options "I have an account", "Register a new demo account"),
  a text field "username" and a secret field "password". Say the password goes straight into the bank's page.
- To log in: fill username, fill the password placeholder, click "Log In".
- If the bank asks for a verification code, call ask_user with one field of kind "otp" (the code is texted to the human's phone,
  never try to read it yourself), fill the placeholder, click "Verify".
- To register: goto ${s.register}. Fill First Name "Demo", Last Name "Tester", Address "1 Test St", City "San Francisco",
  State "CA", Zip Code "94107", Phone "4155550100", SSN "000-00-0000" (all fictional: it's a demo bank), then the username,
  and the same password placeholder in both password fields. Click "Register".
- If the site says the username exists, ask_user for another username (reuse the same password placeholder).
- If the login fails ("could not be verified"), ask once more; after two failures, finish with success=false.
- If registering shows "An internal error has occurred", try once more (reload the register page, fill every field again) with the username plus two digits; if it fails again,
  finish with success=false and say the bank's server is failing.
- When you see "Accounts Overview" or "Welcome", call save_login.`;
}

export function chatTask(id: ChatTaskId, target: Target = defaultTarget()): ChatTask {
  const s = site(target);
  const chore = getChore("pay-electric-bill");
  const fence = { allowedHosts: [s.host], blockedUrls: [/\/gym\/bank\/phone/i] };
  if (id === "connect")
    return {
      ...fence,
      title: `Sign in to ${s.name}`,
      startUrl: s.home,
      task: `Get the human signed in to ${s.name} (${s.home}) and save the login, so later runs start signed in.\n\n${loginSteps(target)}\n\nThen finish with success=true.`,
    };
  return {
    ...fence,
    title: `Pay the electric bill (${s.name})`,
    startUrl: s.billpay,
    successCheck: chore.successCheck,
    task: `Pay my electricity bill at ${s.name} using the Bill Pay form (${s.billpay}).
Payee: Bay Power & Light, 77 Grid St, San Francisco, CA 94107, phone 4155550100, account number 556677.
Amount: 42.50. Pay from my first account. Never guess credentials.

${loginSteps(target)}

After signing in, open Bill Pay (${s.billpay}) and fill the whole form: payee name, address, city, state, zip, phone,
account number, verify account (same number), amount, and pick the first "From account #".
Then call request_approval with the exact payee and amount. Only if it's approved, click "Send Payment" once and observe.
The page should say "Bill Payment Complete". Put the amount, payee, from-account and transaction ID in the summary.
If the confirmation page fails or times out after you clicked, do NOT click Send Payment again: open ${s.activity}, look for a
matching debit, and report what you found.`,
  };
}

/** Which chat task a message asks for, if any, and on which bank. */
export function taskForText(text: string): { id: ChatTaskId; target: Target } | undefined {
  const t = text.toLowerCase();
  const target: Target = /parabank/.test(t) ? "parabank" : /\b(gym|bay bank)\b/.test(t) ? "gym" : defaultTarget();
  if (/\b(pay|bill|electric|electricity)\b/.test(t)) return { id: "pay-bill", target };
  if (/\b(register|sign ?up|sign ?in|log ?in|login|connect|create (an |my )?account)\b/.test(t)) return { id: "connect", target };
  return undefined;
}
