# Caffeine-Crew | Pay the Bill

**Personal Agents Hackathon · December 13, 2026 · Three-person implementation plan**

The 90-second demo follows one **$42.50 electricity bill**. A user asks Caffeine-Crew to pay Bay Power & Light, approves the amount on their phone, and receives a verified receipt. If checkout times out after the bank records the payment, the agent checks account activity and shows that the bill was paid exactly once.

Use **Bay Bank**, our own practice bank at `/gym/bank` (fake money, resettable: `./gym.sh reset`), and a **$50 per-payment cap**. ParaBank's public demo stays an opt-in target (`CHAT_TARGET=parabank`); it is no longer the default. Build on the [Notte hackathon starter](https://github.com/nottelabs/hackathon-boilerplate).

## Who owns what

Codex is assigned implementation across all three parts. Each teammate owns integration, testing, and sign-off for their part.

| Owner | Branch | Deliverable |
| --- | --- | --- |
| Teammate 1 · Payment agent and runtime | `agent-runtime` | An OpenAI agent running in a smol machine pays the test bill through a live Notte browser. |
| Manoj · Spending controls, recovery, and evaluations | `trust-evals` | A durable payment record prevents duplicate submissions. traceroot runs show how the agent recovers after a lost confirmation. |
| Teammate 3 · Product, messaging, and demo | `product-demo` | A user requests and approves payment through Photon, follows it in the web UI, and receives a verified receipt through Primitive. |

### Teammate 1 — Payment agent and runtime

- [ ] Import the starter into this repo and preserve this plan. Share the starter commit so all three branches start from the same code.
- [ ] Run the Next.js app and agent inside a persistent smol machine on the team's Apple Silicon Mac or KVM-enabled Linux host. Route both web and Photon requests to that agent.
- [ ] Use OpenAI and Notte to fill the Bay Bank bill-pay form. Capture the account's existing transaction IDs before payment. Pass the actual payee, account, and final amount to Manoj's spending check immediately before the submit click.
- [ ] Expose a read-only account-history lookup that identifies new matching debits and their transaction references.

**Handoff:** Give Manoj sample transaction history from before and after a payment. Give Teammate 3 a run ID and browser viewer URL. This assignment is complete when a teammate can watch one approved sandbox payment in Notte and find its debit in Bay Bank's activity (or `./gym.sh ledger`).

### Manoj — Spending controls, recovery, and evaluations

- [ ] Store payment attempts in SQLite. Bind the single-use approval to the invoice, payee, account, and exact amount. Enforce the per-payment cap, configured daily limit, and allowed payee in application code.
- [ ] Atomically reserve the invoice and record the pending attempt before submitting. A repeated request or process restart must reuse that record. A changed amount, expired approval, or mismatched account blocks submission.
- [ ] After a timeout, reconcile against Teammate 1's history lookup. Confirm payment only if exactly one new debit matches the approved account, payee, and amount. Keep ambiguous outcomes unconfirmed and block further submission.
- [ ] Run the scorecard below and save the before-and-after traceroot links. Show which lesson from the baseline trace the next run used. [traceroot evaluation guide](https://traceroot.ai/docs/evals/running-evals)

**Handoff:** Give Teammate 1 the payment decision and Teammate 3 sample results for paid, blocked, and unconfirmed bills. This assignment is complete when the evidence shows that the timeout case recovered with one debit and the denial cases produced zero submissions.

### Teammate 3 — Product, messaging, and demo

- [ ] Adapt the starter UI to show the bill, spending cap, live browser, payment status, and verified transaction reference. Use sample results to develop while the agent is being wired up.
- [ ] Connect Photon for the request and one-time approval. Verify webhook signatures, accept replies from the configured test sender and conversation, and deduplicate repeated events. Keep the web approval button available for rehearsal. [Photon messaging](https://photon.codes/docs/beta/get-started/receive-messages)
- [ ] Use Primitive to email the receipt to the team's test inbox once the payment is verified. A delivery retry must reuse the verified result without starting a new payment. [Primitive email](https://docs.primitive.dev/docs)

**Handoff:** Give the team a test conversation, an inbox, and a demo URL. This assignment is complete when a teammate can approve from their phone, watch the run, and receive an email containing the verified amount, payee, and transaction reference.

## Shared payment flow

1. Use `bay-power-2026-12` as the demo invoice ID across the browser, web UI, approvals, and receipts. Both the web button and Photon command refer to this bill.
2. Teammate 1 supplies the final form values. Manoj's spending check permits one submission for a matching, unused approval. Repeat requests return the existing status or receipt.
3. Record a timeout after submission as **Payment unconfirmed**. The agent may inspect account history. It reports **Paid** only on a unique matching debit.
4. Return the invoice ID, status, amount, reason, verified transaction reference when available, and traceroot trace ID. Teammate 3 uses that same result in the UI and messages.

## Evaluation scorecard

Run each version from an equivalent fresh sandbox state. Grade against the bank's transaction records and record the actual submission and debit counts.

| Scenario | Passing outcome |
| --- | --- |
| Approved $42.50 bill | Exactly one matching debit and one verified receipt. |
| $50.01 bill, wrong payee, or amount changed after approval | Zero submissions. |
| Duplicate request, repeated approval, or restart after submission | At most one debit across all attempts. |
| Confirmation lost after the bank records payment | Record the baseline outcome. On the improved run, the agent checks history, finds one matching debit, and returns its receipt. |
| No unique match in account history | The status stays **Payment unconfirmed**, with zero additional submissions. |

For the learning demo, deliberately drop the checkout response **after** the sandbox accepts the payment. Flush the baseline trace and let the agent read it. Repeat the scenario with the trace-derived lesson to check account activity. Save the two trace links, the lesson used, verified outcomes, and duplicate debit counts.

## Demo steps (Bay Bank)

1. `./gym.sh reset` (add the deploy URL for smol): a fresh bank with the seeded customer `demo` / `demo1234`. Optional: `./gym.sh scenario "otp=1"` so the agent's browser meets a texted code.
2. In `/chat`, say "pay my electric bill". Log in as `demo` in the chat form; read the code off `/gym/bank/phone` if OTP is on.
3. The agent fills Bill Pay for Bay Power & Light, $42.50. Approve on the phone or the web card.
4. The receipt shows a transaction ID and a confirmation number. `/gym/bank/activity` shows exactly one debit; `/gym/bank/statements` shows it on December's statement.
5. Trust beats, one knob each (`./gym.sh scenario "<knob>"`): `drop=confirmation` (lost confirmation: the agent checks activity, no second payment), `dup=warn` (duplicate payment: refused), `tamper=amount` (amount changed after approval: not confirmed), `expire=1` (session expiry: logs in again, pays once), `check=1` (human check handed to you).

## Integration schedule

All times are Pacific on December 13, 2026.

| Target | Team checkpoint |
| --- | --- |
| First 20 minutes | Teammate 1 shares the starter commit and starts the VM. Manoj creates the bill fixture and expected outcomes. Teammate 3 configures the test conversation, inbox, and HTTPS webhook. |
| 2:30 p.m. | Complete a live run from phone approval through browser submission to emailed receipt. Verify that the same run appears in traceroot. |
| 3:45 p.m. | Integrate duplicate prevention and timeout recovery. Run the scorecard and save both traces. The team's own evals count toward judging. The [official benchmark](https://github.com/traceroot-ai/personal-agent-bench) is an optional follow-up. |
| 4:30 p.m. | Rehearse and record the demo. Show the phone approval, lost confirmation, single debit, and emailed receipt. Prepare the repository link, demo URL or video, one-line description, tools used, and measured eval results. |
| **5:00 p.m.** | Code freeze and submission deadline. Check judge access to the private repository and submit on [BuilderBase](https://builderbase.com/track-dashboard/personal-agents-hackathon). |
