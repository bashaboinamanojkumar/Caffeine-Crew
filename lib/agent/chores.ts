// Chores the agent knows how to do. Add yours here: a target site, a task, and how to check it worked.
//
// The example runs end to end against Bay Bank, our own practice bank served by this app at /gym/bank
// (lib/gym/bank.ts): deterministic, resettable, fake money. CHORE_TARGET=parabank (or CHAT_TARGET=parabank)
// points it at ParaBank's public demo (https://parabank.parasoft.com) instead. Never point a chore at a
// real account or a real card.
import { config } from "../config";

export type Chore = {
  id: string;
  title: string;
  /** Where the human logs in during "Connect a site". */
  loginUrl: string;
  /** Where the agent starts. */
  startUrl: string;
  task: string;
  /** What the agent will try to pay. Used for the spend check and to verify the page before approval. */
  payment?: { payee: string; amountUsd: number; invoiceId?: string };
  /** Yes/no question answered by Notte on the final page. The run only counts as a success if this passes. */
  successCheck: string;
  /** Templates have no safe public target yet: bring your own test site. */
  template?: boolean;
};

/** Where the bill gets paid. Notte's cloud browser must reach it, so on a deploy the gym is the public APP_URL (or GYM_URL). */
function billSite() {
  if ((process.env.CHORE_TARGET ?? process.env.CHAT_TARGET) === "parabank")
    return { name: "ParaBank demo", loginUrl: "https://parabank.parasoft.com/parabank/index.htm", startUrl: "https://parabank.parasoft.com/parabank/billpay.htm" };
  const gym = `${(process.env.GYM_URL || config.appUrl).replace(/\/$/, "")}/gym/bank`;
  return { name: "Bay Bank", loginUrl: gym, startUrl: `${gym}/billpay` };
}
const bill = billSite();

export const chores: Chore[] = [
  {
    id: "pay-electric-bill",
    title: `Pay the electric bill (${bill.name})`,
    loginUrl: bill.loginUrl,
    startUrl: bill.startUrl,
    task: [
      "Pay my electricity bill using the Bill Pay form.",
      "Payee: Bay Power & Light, 77 Grid St, San Francisco, CA 94107, phone 4155550100, account number 556677.",
      "Amount: 42.50. Pay from my first account.",
      "If you see a login form instead of Bill Pay, stop and tell me to reconnect the site. Never guess credentials.",
    ].join("\n"),
    // One payment per invoice: "Run again" on a paid bill is refused. Set BILL_INVOICE_ID to rehearse with a fresh bill.
    payment: { payee: "Bay Power & Light", amountUsd: 42.5, invoiceId: process.env.BILL_INVOICE_ID || "bay-power-2026-12" },
    successCheck: "Does the page confirm that the bill payment to Bay Power & Light was completed?",
  },
  {
    id: "cancel-membership",
    title: "Cancel a membership (template)",
    loginUrl: "https://example.com/",
    startUrl: "https://example.com/account",
    task: "Cancel my gym membership. Decline every retention offer. Report the cancellation confirmation number.",
    successCheck: "Does the page confirm the membership is cancelled?",
    template: true,
  },
  {
    id: "dispute-charge",
    title: "Dispute a charge (template)",
    loginUrl: "https://example.com/",
    startUrl: "https://example.com/transactions",
    task: "Find the $19.99 charge from STREAMFLIX on Dec 2 and file a dispute: I cancelled on Nov 28. Report the case number.",
    successCheck: "Does the page confirm a dispute was filed?",
    template: true,
  },
];

export function getChore(id: string): Chore {
  const c = chores.find((x) => x.id === id);
  if (!c) throw new Error(`Unknown chore "${id}". Known: ${chores.map((x) => x.id).join(", ")}`);
  return c;
}
