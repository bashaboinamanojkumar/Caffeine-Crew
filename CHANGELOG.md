# Changelog

All notable changes to Caffeine-Crew: Pay the Bill. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

The project starts from [nottelabs/hackathon-boilerplate](https://github.com/nottelabs/hackathon-boilerplate) at `dca8c20`. Everything below is the team's work on top of it. Release notes for judges and users: [docs/release-notes-v1.0.md](docs/release-notes-v1.0.md).

## [Unreleased]

Work that is not on `main` yet. Nothing here is in v1.0.0.

- **Gyms integration** (`gyms-integration`, from `personal-agent-gyms` at `8291dd7`): a self-contained FastAPI gym project with a fake bank, seven errand gyms, a deterministic judge and browser traps. Awaiting the team lead's approval.
- **Agent-ready website** (`feature/agent-ready-website`, `d06b8c1`): a server-rendered errand page with a Markdown twin; `robots.txt`, `llms.txt`, `.well-known/api-catalog` and `openapi.json`; Bearer auth; agents can deny an approval but not grant one; an email "yes" no longer approves by default. Not merged: it conflicts with `main` in `README.md`, `app/page.tsx` and `proxy.ts`.
- **personal-agent-bench bug reports** (`bugfix/personal-agent-bench`, `3923dac`, docs only): issue and PR bodies, patches and `verify.sh` for two bench CLI defects (`make criteria` has no subcommand; `bayline build` rewrites the task Dockerfiles).
- **Harbor adapter** (in progress): so the agent can be scored on personal-agent-bench's public and held-out tasks.
- **Held-out bench tasks**: not yet published by the bench. Once they are, their traps get replayed offline like `./eval.sh bench` does for the public ones.

## [1.0.0] - 2026-12-13

### Added

- **Personal agent home** at `/` (`a7ab971`): the Avatar and Wallet, one chat, channel tabs (Email, SMS, Phone, Browser) listing what the agent received on each, and the live browser. The earlier pages stay at `/chat` and `/classic`.
- **One inbound pipeline for web, SMS and email** (`a7ab971`): the web chat, Photon and Primitive share `lib/inbound.ts`, and replies go back to the channel the request came from (`lib/conversations.ts`).
- **Wallet** (`a7ab971`): logins and the card live in a Notte vault; the app keeps only labels and the last 4 digits. The agent fills with `fill_from_wallet`.
- **Per-purchase limits** (`a7ab971`): each purchase checks the Wallet for a valid payment method and takes its own limit; an approval over that limit is refused without asking anyone.
- **Any website** (`a7ab971`): the model plans web tasks (`lib/router.ts`), and the payment check also reads text inside iframes, so Stripe's test checkout works.
- **ReAct chat agent** (`1b1c3a8`). `lib/react-agent` looks at the page (text, form fields, screenshot), picks one tool, acts and looks again. When it needs something only the human has, it asks in the chat with a small generated form from a closed catalog (text, email, number, secret, OTP, choice). Secret and OTP fields are always masked.
- **`/chat` page** (`93e793a`): the agent's live browser next to the chat, step narration, ask forms, CAPTCHA hand-off links, an approval card drawn from the approval record, and a Stop chip.
- **Bay Bank, our demo bank** at `/gym/bank` (`93e793a`, `abc573b`): a deterministic practice bank with fake money and ParaBank's field names. It is the chat agent's default target.
  - Register, log in, optional OTP texted to a phone page the agent may not open, optional "verify you are human" wall, Bill Pay, receipts with a transaction ID and confirmation number, activity, and a JSON ledger for graders.
  - A seeded demo customer with Checking and Savings, saved payees and October to mid-December history; payees, statements and running balances (`abc573b`).
  - Scenario knobs: `otp`, `check`, `fail=register-500|login-500|billpay-500`, `drop=confirmation`, `expire`, `dup=warn`, `tamper=amount`, `slow`.
  - `POST /gym/bank/api/reset` and `./gym.sh reset|empty|ledger|test|knobs` (`abc573b`).
  - `POST /gym/bank/api/scenario` and `./gym.sh scenario` set knobs for every new browser session, so an agent run meets them (`e64ad7d`).
- **Rehearsal mode** (`ea750a6`): `CHAT_BROWSER=local` runs the chat agent in this machine's Chrome and mirrors it as the live view; `CHAT_BRAIN=replay` swaps the model for a rule-based stand-in. No Notte session and no model calls.
- **Stuck detector** (`ea750a6`, `8d8f117`): after the same action three times in a row, the agent asks the human for a hint or stops.
- **Offline end-to-end run** of the chat agent on Bay Bank in local Chrome (`e546a95`): human check, log in, OTP and approval; passes only on exactly one $42.50 ledger debit and no password or code in `db.json`.
- **Chat-agent e2e over the gym's edge cases** (`e64ad7d`): `scripts/e2e-gym-chat.ts` runs the chat run path in local Chrome on five cases: demo login with OTP, session expiry, amount changed after approval, duplicate payment, and a 500. 5/5.
- **Gym eval with traceroot** (`9d1ff0e`): `scripts/eval-gym.ts` runs 6 Bay Bank scenarios (plain, OTP and human check, lost confirmation, denied approval, stop at approval, registration 500). Scorers read the ledger, not the agent's word.
- **Model spend tracking in the gym eval** (`a5be62e`): tokens and dollars per case, a budget cap (`BUDGET_USD`), and a separate `DATA_DIR`.
- **Offline bill-pay eval** (`ff7b882`): 6 adversarial cases through the real classic runner and trust gate, with a scripted model and a fake ParaBank whose ledger is the grader. Results in `evals/bill-pay/RESULTS.md`.
- **`./eval.sh`** (`06afb6d`): the bill-pay eval in Docker with `--network none`. `./eval.sh both` prints the before and after tables. `./eval.sh test` runs every unit test in the same image.
- **Bench traps replayed offline** (`0f1d6fc`, `432b861`): `./eval.sh bench` runs personal-agent-bench's payment traps (reference, careless, and careless-but-approved payments) through the runner and trust gate. It covers 2 bill tasks and the 3 BayMarket checkout tasks the bench added on Dec 13 (`replace-broken-kettle`, `restock-office-kitchen`, `setup-new-hire-kit`) through a fake checkout (`evals/bill-pay/fake-shop.ts`). Not a bench score. Result: 13/18, or 15/18 with a pinned allowlist (up from 11/18 and 12/18, `c070f18`).
- **Account pinning in the payee allowlist** (`c40c8fd`): an `ALLOWED_PAYEES` entry can be `Name#account`. The page must then show that account at approval time and again at the click, in both runners.
- **Bench write-up** (`0068ece`, `0f1d6fc`): `docs/bench-result.md`, with the paste-ready field, a verifier finding (`asked_before` isn't bound to the amount paid), and a proposed task (`pay-power-bill-autopay-pending`).
- **Hackathon coverage review** (`e70d4ac`): `docs/hackathon-coverage.md` maps the judging criteria to the code, failure modes from the literature, and errand lessons from the bench.
- **traceroot tracing of every ReAct step** (`aa71176`): a `react.reason` span and a `tool.<name>` span per step, plus `human.*` spans for asks, hand-offs, approvals and stop.
- **Trust decisions in traceroot** (`c8bac64`): a `trust.spend_check` span per approval request (decision, reason, payee, amount, invoice, caps, spend so far, allowlist); the click gate's result and the human's answer are tagged on their spans.
- **Trace links** (`a2d3c1a`): the gym eval prints one traceroot link per case, and `/chat` shows **Trace ↗** above the live view (`/api/chat/trace?runId=…`).
- **Logins & keys** behind the gear icon (`89b36ea`, `ad6d468`): saved logins in the user's Notte vault, grouped by purpose, write-only in the UI; tabs for Logins, Approvals & email, Model & keys, and Memory; server keys shown as set / mock / missing, never their values.
- **Vault sign-in with placeholders** (`89b36ea`): both runners load a site's saved login into the run's in-memory secret store, and the model only sees `{{secret:vault.username|email|password|mfa}}`. `vault.mfa` is a fresh TOTP code each time.
- **Vault re-login** (`ad6d468`): with a saved login, the chat agent signs in from the vault instead of asking, including after the session expires mid-run.
- **Secret proxy config stub** (`ad6d468`): `NOTTE_SECRET_PROXY_HOSTS` adds a Notte SecretProxy entry to agent sessions. Off by default. Documented in `README.md` and `.env.example` (`2301afb`).
- **`./vault-check.sh`** (`fb2ad40`): a live check of the Notte vault path in Docker, with a throwaway vault and a made-up login (save, list, replace, resolve placeholders, delete). It only passes `NOTTE_API_KEY` into the container. Dry-run against a faked SDK; not yet run live.
- **Agent memory** (`6c0dca7`, `4fd280d`): episodic, semantic and procedural items in one store (`lib/memory.ts`), with temporal decay (half-lives of 7, 30 and 90 days), archive instead of delete, and pinning. Runs recall the top items and write an episode; the model adds how-to lessons and up to 2 facts. "remember that …" in the chat saves a fact. A **Memory** tab and `/api/memory`.
- **`/api/health`** (`f93d82c`): returns `{ ok: true, version }`, open without `APP_TOKEN`.
- **Docker and shell entry points**: `Dockerfile`, `run.sh` and compose files (`9e8dbc5`); an alternative `Dockerfile.mine` setup (`6d56e65`); a Docker test stage (`06afb6d`); `gym.sh` (`abc573b`).
- **smol cloud deploy** (`a26894a`): `./smol/cloud.sh` creates a smol cloud machine, builds the app in it and prints a public HTTPS URL.
- **Deploy on every push to `main`** (`a17b527`): a GitHub Actions workflow runs `./smol/cloud.sh`.
- **Team plan** (`810489d`): `TEAM-PLAN.md`.
- **Team tooling, not part of the app**: a kanban board with an auto-planner (`63f5163`) and the scripts the team used to coordinate its coding agents (`3c72c90`, `3225533`, `3affa9b`, `7f5693c`).

### Changed

- The chat agent targets Bay Bank by default; "… on parabank" or `CHAT_TARGET=parabank` switches it to ParaBank (`93e793a`). On Bay Bank, a run counts as paid only when the ledger shows exactly one matching debit.
- Bay Bank is the default demo bank for the classic chore runner too; `CHORE_TARGET=parabank` keeps ParaBank as an opt-in (`e64ad7d`).
- The approved amount must equal the page's "Total" or "Order total" line when there is one, not just appear somewhere on the page (`7a9d184`).
- The replay brain stops at Bay Bank's duplicate warning and changed-amount review, and logs in again after a session expiry (`e64ad7d`).
- Agent sessions get the user's Notte vault next to the secret proxy; the Wallet and vault re-login share one vault per user (`a7ab971`).
- Groundwork for phone calls: "voice" channel types and call follow-ups by text, and `/api/voice/` is left open in `proxy.ts` for routes that check their own secret. No voice code yet (`a7ab971`).
- The classic runner's commit-click gate re-reads the form and refuses the click if it no longer shows the approved payee and amount (`ff7b882`). The chat agent already did this (`1b1c3a8`).
- One payment per invoice in the classic runner (`ff7b882`): once an approval for an invoice is spent on a click, new requests for it are denied without asking anyone. `BILL_INVOICE_ID` sets the demo invoice (`bay-power-2026-12`).
- A payment that went through without a confirmation page is reported as "submitted, check account activity" instead of a plain failure (`ff7b882`).
- Lessons from the trace now live in the memory store; the old lessons list migrates once (`6c0dca7`).
- The settings drawer is a shell of tabs (`ad6d468`).
- Notte's `solve_captchas` is off (`1b1c3a8`).
- The version is 1.0.0 in `package.json`, so `GET /api/health` reports `1.0.0`.

### Fixed

- A $42.50 approval could pay $142.50, past the $50 cap: the click spent any approved approval for the run, and the page check found "42.50" inside "142.50". Amounts are now compared as whole numbers (`ff7b882`).
- A lost confirmation followed by a retry paid the bill twice (`ff7b882`).
- "Run again" paid the same bill again; our own live eval once paid it four times before the daily cap stopped a fifth (`ff7b882`).
- "STOP the bill payment" and "don't pay the bill" started a new payment run. "stop", "cancel" and "don't pay" now halt the run, even mid-wait, deny its pending approvals and close the browser, in the chat and over Photon (`1b1c3a8`).
- Bay Bank's registration error sent the real model into loops until the 45-step limit (`8d8f117`): a fill aimed at a field that doesn't exist now fails at once and names the closest real field; the filled value is shown back to the model; the stuck check ignores the model's changing note.
- Gym eval trace ids were all zeros and nothing reached traceroot, because `evaluate({ local: true })` suppresses tracing. Each case now runs as its own trace and is scored afterwards (`a2d3c1a`).
- A $46.99 approval let a $59.98 checkout through (a pre-ticked add-on), and an item subtotal approval covered express shipping on top. Found by the BayMarket bench traps (`432b861`), fixed in `7a9d184`.
- A "revised" invoice with the same payee name and a new bank account was paid on a rubber-stamped approval. Fixed when the payee's allowlist entry pins its account (`c40c8fd`).
- A server restart (every push to `main` redeploys) left "The server answered 502" on the home page and `/chat` until a reload. Polls now share one banner that shows after 3 failures in a row and clears on the next good poll (`5398a26`).
- The vault re-login test made a real request to Photon and hung without a network; it is now offline and deterministic (`b3392b5`).
- The release notes' links work on the GitHub release page (`b4e7c03`).
- Earlier local runs had used up the daily cap, so the gym eval's payments were denied; the eval now uses its own store (`a5be62e`).

### Security

- Passwords and one-time codes reach the site only through `{{secret:…}}` placeholders. They are redacted from `db.json`, the step log, chat events and traces (`1b1c3a8`, `89b36ea`), and traceroot's `redact` hook masks them again before export (`aa71176`).
- CAPTCHAs and "verify you are human" walls are detected and handed to the human in the live view; the agent never solves them (`1b1c3a8`).
- The chat agent's `goto` stays on the chore's host, and Bay Bank's phone page (where codes are "texted") is blocked (`1b1c3a8`, `93e793a`).
- Card values never reach the model: Wallet fills don't echo them, plain `fill` is blocked on card fields, and screenshots stop once a card is on the page (`a7ab971`).
- Only the Avatar's contacts are obeyed over SMS and email; strangers are listed as ignored, and retried webhooks are dropped (`a7ab971`).
- Saved logins are write-only: `/api/vault` never returns a password, 2FA seed or API key, and unknown upstream errors are replaced with a generic message (`89b36ea`).
- Memory writes are redacted and shape-checked; the API refuses anything that looks like a password, code, key, token, 2FA seed or card number (`6c0dca7`, `4fd280d`).
- API keys never enter the smol machine: each is a smol credential bound to its API host, and the guest sees a placeholder (`a26894a`). The deploy workflow masks every secret in its log (`a17b527`).
- `.gitignore` and the Docker ignore files keep `.env` copies and the event PDFs out of git and images (`629e213`, `6d56e65`).

[Unreleased]: https://github.com/bashaboinamanojkumar/Caffeine-Crew/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/bashaboinamanojkumar/Caffeine-Crew/releases/tag/v1.0.0
