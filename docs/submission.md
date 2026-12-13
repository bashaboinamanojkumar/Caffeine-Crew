# BuilderBase submission (due 16:50; code freeze 16:55)

These are the fields listed in "01 Event Essentials". Fill the two blanks, check the facts against the demo you actually ran, then paste.

**Project name:** Caffeine-Crew: Pay the Bill

**One-line description:** A personal agent that pays your bills in a real browser, asks before it spends, can't pay the same bill twice, and shows every decision in a replayable trace.

**GitHub repo:** ________ (make sure the judges have access)

**Live URL:** ________ (the smol cloud deploy; `./smol/cloud.sh` prints it). Video: optional.

**Tools:**
- **smol machines:** the agent runs in a microVM; `./smol/run.sh`, `./smol/cloud.sh`, and a deploy on every push to main.
- **Notte:** cloud browser, a profile per user, live view, the page API, and a vault for logins.
- **traceroot:** a span for every model call, tool call and trust decision; evals with `evaluate`.
- **Photon:** texts and approvals.
- **Primitive:** the agent's email inbox and receipts.
- **OpenAI**, through the Vercel AI SDK.

**Containment details:**
- **Sandbox.** The agent runs in a smol microVM.
  - Egress is allowlisted to the APIs it needs (`--allow-host`).
  - API keys never enter the VM: smol injects them on the host, only on HTTPS calls to the matching host, and the guest sees placeholders.
  - The repo is mounted read-only.
- **Fake money only.** Payments happen in Bay Bank, our deterministic practice bank (or the public ParaBank demo).
- **Hard limits in code, before any human is asked:** $50 per payment, a daily cap and a payee allowlist.
- **Commit clicks are gated.** A click that pays, submits, cancels or disputes is blocked without an approval. The approval is bound to the payee and amount: the click is refused if the form changed after approval.
- **One payment per invoice.** A retry after a lost confirmation, or "Run again", is refused.
- **Secrets.**
  - Passwords and one-time codes reach the site only through `{{secret:…}}` placeholders. They are redacted from the database, the logs and the traces.
  - Saved logins live in the user's Notte vault and are write-only in the UI.
  - CAPTCHAs are handed to the human, never solved.
- **Access.** "stop" halts a run and denies pending approvals. The app sits behind a shared token; webhooks check signatures.

**Bench result:** paste the box from `docs/bench-result.md`. Report public and held-out results separately, as 05 asks.
