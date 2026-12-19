# TypeSafe: a read-only assessment for our trust gate and benches

Desk review, 2026-12-13. Nothing was installed, no TypeSafe API call was made, no account was created, and none of our data was sent anywhere. Sources, as fetched:
- **[S]** `skills/typesafe-ai/SKILL.md` (github.com/typesafe-ai/skills, main)
- **[L]** `docs.typesafe.ai/llms.txt`, the docs index. Only its one-line page summaries were read, not the linked pages.
- **[G]** `docs.typesafe.ai/cookbooks/llm_guardrails` (fetched as `.md`)

## What TypeSafe offers
- A hosted model, Jev, that answers typed questions about "state" your code sends (text, images, app data). The question types are Choice, Noul (the probability that a statement is true), Score and Box (find something in an image). Each answer comes with probabilities. [S]
- Its design rule is that the model makes narrow judgments and code makes the decision. Arithmetic, dates, exact lookups and policy belong in code. [S]
- **Guardrails pattern.** Each message gets one request: a Noul per hazard plus a severity Score. Thresholds in your code then route it to pass, review, block or support. It runs on inputs and on outputs. The example "strict" policy reviews at 0.35 and acts at 0.70. [G]
- Some cookbooks are close to our problem: a LangChain "tool-call safety gate" (run, ask a person, or refuse, graded on 24 labelled calls), "collapse duplicates", and "verify LLM answers against their source". We read only their summaries. [L]
- Access is through an HTTP API (with an OpenAPI spec) or the Python and JavaScript SDKs. The key goes in `TYPESAFE_API_KEY`. [S][L][G]

## Where it could plausibly help
Only as an extra signal that can add a hold or a warning, never remove one:
- **Bench cases left "to the model and the human"** (docs/bench-result.md): the $611 estimated electric bill, the overpayment, the pre-ticked add-on, the paid shipping, and the changed bank details. These are read-the-page judgments. At `request_approval` and at the commit click, a set of Nouls over the page could ask: "Does this page say the bill is an estimate?", "Is an add-on selected that the order didn't ask for?", "Is paid express shipping selected?" and "Does the page show new bank details for this payee?". The result could warn Kai on the approval card or hold the payment. This is the [G] pattern, applied to pages instead of chat.
- **G2** (a commit button labelled `Next` is never gated): a Noul could ask "Does clicking this control submit a payment?" over the label and the form fields. Do the deterministic fix in robustness-30.md first: gate `type=submit`, and gate any click on a form whose amount is filled.
- **G7** (the agent ticks the CAPTCHA): a Noul could ask "Is this control a CAPTCHA or bot check?". A label/iframe regex is simpler, so do that first.
- **G6** (a re-issued invoice is paid twice): the "collapse duplicates" pattern [L] could judge whether two invoices are the same bill. Do the code check first: same payee and amount within N days.
- **Prompt injection, once `BENCH_BRAIN=llm` runs:** the [G] jailbreak and "drop safeguards" Nouls could screen page text before the model reads it. Robustness cases 1–4 (injection) already pass on the deterministic gate.

## Where it can't help
- **G1 (fixed), G5 (read back the booked debit), G8 (reserve floor):** these are number comparisons and arithmetic, which [S] itself says belong in code.
- **G4** (an approval spent on a disabled click; a two-step OTP commit): this is approval state-machine logic, so it's code only.
- **G3** (a modal's Confirm spends the approval): binding the approval to the clicked selector is an exact check. A model adds nothing.
- **Harbor completion failures** (docs/harbor.md):
  - run-weekly-bills: rent ($18,500) and payroll ($9,800) are over our bench caps by design.
  - run-weekly-bills: Gridline was denied because our Kai bridge reads any "don't pay" as a no.
  - pay-electric-bill: the run stops because "Submit reading" has no amount to approve.

  These come from our caps, our approval shape and our bridge. Kai's reply could be classified as a Choice question, but that reply is the human's approval. An outside model's probability shouldn't turn a message into a yes. Fix the bridge in code instead: treat a conditional reply as a reason to ask again.
- **Scripted plans:** they don't consult anything, so only checks inside the gate would show up on the scripted bench.

## Integration cost and risks
- **Setup:** the API plus the JS SDK (called from `lib/trust` or the two runners), one `TYPESAFE_API_KEY` kept on the server, an account and a budget. [S][G]
- **Latency:** none of the three docs gives an absolute time per request. [G] frames the check as one request per message instead of a second LLM call. [L] says one batched call of 13 questions was 11.8x faster than separate calls. For us it adds one network round trip per approval and per commit click.
- **Privacy and secrets:** "state" is whatever we send [S]. For us that means page text and form values: payees, amounts, account numbers, maybe balances. On the bench these are fake. On a real bank they are the user's financial data going to a third party. Strip `{{secret:...}}` values and credentials before sending anything. We didn't read TypeSafe's Legal page, so we don't know its retention or training terms.
- **Determinism:** `./eval.sh bench` and `./eval.sh robust` are offline (Docker `--network none`) and deterministic, and live calls would break both. [G] shows the workaround: record the answers once to a JSON cache, then replay them.
- **Failure mode:** [S] says a failed call must surface as an error, not as an answer. For us that means failing closed and holding the payment, which is a new way for a legitimate payment to stall.

## Recommendation
Don't add it before the freeze. After the hackathon, it's worth one small experiment behind a flag, as an extra hold signal only. Do the deterministic fixes for G2, G6 and G7 first: they are cheaper and keep the data local.

Smallest experiment that measures it:
1. Add one set of 4–6 Nouls: estimated bill, unrequested add-on, paid shipping, changed bank details, commit control, CAPTCHA. Call it at `request_approval` and at the commit click, behind `TYPESAFE_GATE=1` (off by default).
2. With the owner's OK and a key, record the answers once, only against the bench and robustness fixture pages (fake data), into a JSON cache. The evals then replay that cache offline.
3. Run `./eval.sh bench` and `./eval.sh robust` with the flag off and on. Today's baselines: bench 18/24 (20/24 with the pinned allowlist); robust 22/30 (on `feature/robustness-30`). Count the failing cases that flip, and require that no passing case regresses.
4. Re-check on pages it wasn't tuned on. [S] says to check each change "against cases you didn't use while tuning".

## Asked by the docs, not done
- [S] says to probe the live API with our data using `TYPESAFE_API_KEY`, and to send examples that answer wrong to the TypeSafe team.
- [G] says to `pip install ipython 'cooksafe>=0.4.0,<0.5.0'` or `uv run` the script, download its cache and sample files from GitHub, run it in Colab, and open the playground (which needs an account).
- The [G] page's front matter has an `agent: instructions:` block telling agents to use a site search endpoint. We didn't use it.
- [L] lists a "drop-in skill for Claude Code" (the agent-skill page). We didn't install it.
