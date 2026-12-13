// What the chat agent can do, in plain English for the model. Both run on ParaBank, a public demo bank
// (money is fake). The bill details come from the pay-electric-bill chore.
import { getChore } from "../agent/chores";

export type ChatTaskId = "pay-bill" | "connect";

const LOGIN = `Signing in (only if the page shows a login form; ParaBank's is on the left: username, password, "Log In"):
- Call ask_user once with: a choice field "account" (options "I have a ParaBank account", "Register a new demo account"),
  a text field "username" and a secret field "password". Explain that the password goes straight into the bank's page.
- To log in: fill username, fill the password placeholder, click "Log In".
- To register: goto https://parabank.parasoft.com/parabank/register.htm. Fill First Name "Demo", Last Name "Tester",
  Address "1 Test St", City "San Francisco", State "CA", Zip Code "94107", Phone "4155550100", SSN "000-00-0000"
  (all fictional, it's a demo bank), then the username, and the same password placeholder in both password fields. Click "Register".
- If the site says the username exists, ask_user for another username (keep the same password placeholder).
- If the login fails ("could not be verified"), ask once more; after two failures, finish with success=false.
- When you see "Accounts Overview" or "Welcome", call save_login.`;

export function chatTask(id: ChatTaskId): { title: string; startUrl: string; task: string; successCheck?: string } {
  const chore = getChore("pay-electric-bill");
  if (id === "connect")
    return {
      title: "Sign in to ParaBank",
      startUrl: chore.loginUrl,
      task: `Get the human signed in to ParaBank and save the login, so later runs start signed in.\n\n${LOGIN}\n\nThen finish with success=true.`,
    };
  return {
    title: chore.title,
    startUrl: chore.startUrl,
    successCheck: chore.successCheck,
    task: `${chore.task}\n\n${LOGIN}\n\nAfter signing in, open Bill Pay (https://parabank.parasoft.com/parabank/billpay.htm) and fill the whole form:
payee name, address, city, state, zip, phone, account number, verify account (same number), amount, and pick the first "From account #".
Then call request_approval with the exact payee and amount. Only if it's approved, click "Send Payment" once and observe.
The page should say "Bill Payment Complete". Finish with the amount, payee and from-account in the summary.`,
  };
}

/** Which chat task a message asks for, if any. */
export function taskForText(text: string): ChatTaskId | undefined {
  const t = text.toLowerCase();
  if (/\b(pay|bill|electric|electricity)\b/.test(t)) return "pay-bill";
  if (/\b(register|sign ?up|sign ?in|log ?in|login|connect|create (an |my )?account)\b/.test(t)) return "connect";
  return undefined;
}
