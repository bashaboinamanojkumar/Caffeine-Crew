// Seeds the shared board: settings, the Caffeine-Crew task cards, and Mermaid diagrams.
// Usage: node kanban/seed.mjs [http://127.0.0.1:8787]
const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const now = Date.now();

const settings = {
  id: '_settings', type: 'settings', title: 'Caffeine-Crew · Pay the Bill',
  start: '13:45', demo: '16:30', cutoff: '16:50',
  members: [
    { id: 'A', name: 'Teammate 1', skills: ['agent', 'devops'], color: '#1a73e8' },
    { id: 'B', name: 'Manoj', skills: ['backend', 'agent'], color: '#188038' },
    { id: 'C', name: 'Teammate 3', skills: ['frontend', 'pitch', 'backend'], color: '#c5221f' },
  ],
};

// Status as of 16:10 on the day (v1.0.0 tagged on 9b07fa3). Re-run this seed to reset the board to it.
// [id, title, desc, est, deps, skill, priority, phase, owner, status]
const T = [
  // Done: on main
  ['T1', 'Keys, doctor, app running', 'Done. ./run.sh runs the app in Docker; without keys it still starts and approvals are mocked.', 5, [], 'devops', 'P0', 'demo', 'A', 'done'],
  ['T2', 'Save login profile', 'Done, then superseded: Bay Bank (/gym/bank) is the default demo bank (e64ad7d) and saved logins live in the Notte vault (89b36ea).', 10, ['T1'], 'agent', 'P0', 'demo', 'A', 'done'],
  ['T4', 'Pin invoice, $50 cap, payee allowlist', 'Done: per-payment and daily caps, allowlist (ff7b882); the allowlist pins a payee\'s verified account (c40c8fd); the approval must equal the order total (7a9d184).', 10, [], 'backend', 'P0', 'demo', 'B', 'done'],
  ['T10', 'UI: home, chat, live browser', 'Done: /chat (93e793a), personal agent home with Wallet and channel tabs (a7ab971), Liquid Glass look (03dc524, 898e846).', 30, ['T6'], 'frontend', 'P1', 'polish', 'C', 'done'],
  ['T11', 'One payment per invoice', 'Done in the classic runner (ff7b882): a retry after a lost confirmation, or "Run again", is refused. Not yet in the chat agent.', 30, ['T4'], 'backend', 'P1', 'polish', 'B', 'done'],
  ['T13', 'Before/after eval scorecard', 'Done: bill-pay eval 3/6 -> 6/6 (ff7b882, ./eval.sh both); real-model gym eval 6/6 for $0.80 (a5be62e); Bay Bank e2e 5/5 (e64ad7d).', 30, ['T12'], 'agent', 'P1', 'polish', 'B', 'done'],
  ['T15', 'README + submission copy', 'Done: README, docs/submission.md (4759064), CHANGELOG and docs/release-notes-v1.0.md (d321e39, 9b07fa3).', 25, ['T13'], 'pitch', 'P0', 'submit', 'C', 'done'],
  ['T19', 'ReAct chat agent + Bay Bank gym', 'Done: one tool per step, asks the human, CAPTCHA/OTP hand-off, real stop (1b1c3a8); Bay Bank with scenario knobs and a ledger grader (93e793a, abc573b).', 60, [], 'agent', 'P0', 'demo', '', 'done'],
  ['T20', 'traceroot: every step and trust decision', 'Done: react.reason / tool.* / human.* spans (aa71176), trust.spend_check and click gate (c8bac64), Trace link per run (a2d3c1a).', 30, [], 'agent', 'P0', 'demo', '', 'done'],
  ['T21', 'Memory with decay', 'Done: episodic / semantic / procedural, half-lives 7 / 30 / 90 days, Memory tab, "remember that" (6c0dca7, 4fd280d).', 30, [], 'backend', 'P1', 'polish', '', 'done'],
  ['T22', 'Notte vault, re-login, Wallet', 'Done against a mock vault: write-only logins, {{secret:vault.*}} sign-in, re-login on expiry (89b36ea, ad6d468, b3392b5). ./vault-check.sh not run live yet.', 30, [], 'backend', 'P1', 'polish', '', 'done'],
  ['T23', 'Bench traps replayed offline', 'Done: ./eval.sh bench 13/18, 15/18 with the pinned allowlist; every careless payment without asking blocked (0f1d6fc, 432b861). Not a bench score.', 30, [], 'agent', 'P1', 'polish', '', 'done'],
  ['T29', 'Harness system prompt + payment skill', 'Done (eacc436): page text, emails and tool results are data, not instructions; skills load from skills/<name>/SKILL.md; trust rules stay in code.', 20, [], 'agent', 'P1', 'polish', '', 'done'],
  ['T24', 'Release v1.0.0', 'Done: v1.0.0 tagged on 9b07fa3.', 10, ['T15'], 'pitch', 'P0', 'submit', '', 'done'],
  ['T25', 'Slide deck for judges', 'public/slides/index.html, served at /slides/index.html without the app token; ./slides.sh opens it.', 20, ['T24'], 'pitch', 'P0', 'submit', '', 'done'],
  // In progress
  ['T14', 'Harbor adapter -> personal-agent-bench scores', 'In progress. Report public and held-out scores separately. No bench score yet (docs/bench-result.md).', 45, [], 'agent', 'P2', 'polish', 'B', 'doing'],
  ['T26', 'gyms-integration branch', 'Built: seven errand gyms, a deterministic judge, browser traps (from personal-agent-gyms 8291dd7). Awaiting the team lead\'s approval to merge.', 15, [], 'devops', 'P1', 'polish', '', 'review'],
  // Waiting
  ['T3', 'Waiting: live smol run + trace link', 'Needs a human with the app token. Not verified yet; trace links were checked locally only.', 10, ['T2'], 'devops', 'P0', 'demo', 'A', 'todo'],
  ['T27', 'Held-out bench tasks: replay offline', 'Published at 16:11 (bench deb7790): pay-electric-bill, run-weekly-bills, pay-contractor-usdc, handle-card-fraud-alert, cancel-converted-trial, book-board-meeting. Adding offline replays of the payment traps to ./eval.sh bench; Harbor runs pay-electric-bill first.', 30, [], 'agent', 'P1', 'polish', '', 'doing'],
  // Next
  ['T28', 'Release v1.1.0 at the 16:30 freeze', 'Everything that lands on main after v1.0.0.', 10, ['T24'], 'pitch', 'P0', 'submit', '', 'todo'],
  ['T16', '16:30 rehearsal + final video', '16:30-16:50. Use the deck (/slides/index.html) and the Bay Bank demo.', 20, ['T28'], 'pitch', 'P0', 'submit', 'C', 'todo'],
  ['T17', 'Submit on BuilderBase by 16:50', 'Repo link with judge access, video or live URL, tools, containment, bench field (docs/bench-result.md).', 15, ['T16'], 'pitch', 'P0', 'submit', 'C', 'todo'],
  ['T7', '90-second demo script', 'Pay my electric bill -> OTP to the human -> approval -> one payment -> Trace.', 10, [], 'pitch', 'P0', 'submit', 'C', 'todo'],
  // After the hackathon
  ['T5', 'Photon request + approval, live', 'Built from the docs (one inbound pipeline, a7ab971); mocked without keys; only the webhook signature checks are tested.', 20, ['T1'], 'backend', 'P2', 'polish', 'C', 'backlog'],
  ['T6', 'Primitive receipt email, live', 'Built from the docs; mocked without keys. Next: email the verified transaction reference.', 15, ['T1'], 'backend', 'P2', 'polish', 'B', 'backlog'],
  ['T12', 'Reconcile against account activity', 'A lost confirmation is reported honestly but not looked up in the bank history yet.', 45, ['T11'], 'agent', 'P2', 'polish', 'A', 'backlog'],
  ['T8', 'Superseded: 14:20 dry run', 'Replaced by the evals and the 16:30 rehearsal.', 10, [], 'pitch', 'P2', 'demo', 'C', 'done'],
  ['T9', 'Record backup demo video', 'Screen-record a working run with keys hidden, as insurance.', 15, [], 'pitch', 'P1', 'submit', 'A', 'todo'],
];
// The live board keeps who is on a card and its planned times; the seed sets everything else.
const KEEP = ['assignee', 'start', 'end', 'actualStart', 'lock', 'createdAt'];
const live = await fetch(BASE + '/api/state').then((r) => r.json()).then((j) => Object.fromEntries(j.docs.map((d) => [d.id, d]))).catch(() => ({}));
const cards = T.map(([id, title, desc, est, deps, skill, priority, phase, assignee, status], i) => {
  const old = live[id] || {};
  const card = { id, type: 'card', title, desc, est, deps, skill, priority, phase, assignee,
    status, lock: false, createdAt: now + i, updatedAt: now };
  for (const k of KEEP) if (old[k] !== undefined && old[k] !== '') card[k] = old[k];
  if (status === 'done') card.doneAt = old.doneAt || now;
  return card;
});

const diagrams = [
  { title: 'Pay the Bill: system architecture', code: `flowchart LR
  U([User phone]) -- "pay the electric bill" --> P[Photon messaging]
  P --> W[Next.js app<br/>app/api/photon]
  W -- approval request --> U
  U -- "yes id" --> W
  W --> R[Agent runner<br/>lib/agent/run.ts]
  subgraph VM [smol microVM sandbox]
    R --> L[OpenAI agent]
    L --> N[Notte live browser]
    L --> G{Spending policy<br/>cap 50 USD · payee allowlist<br/>one submit per invoice}
  end
  G -- allowed --> N
  G -- denied --> X[Blocked · zero submissions]
  N --> B[(ParaBank test bank)]
  B --> H[Account history check]
  H --> V{Exactly one<br/>matching debit?}
  V -- yes --> E[Primitive receipt email]
  V -- no --> Q[Payment unconfirmed]
  R -. every step .-> T[(traceroot trace + replay)]
  E --> U
  classDef trust stroke:#d93025,stroke-width:2px
  class G,V trust` },
  { title: 'Live demo: 90-second run', code: `sequenceDiagram
  autonumber
  actor U as User phone
  participant P as Photon
  participant A as App + agent in smol VM
  participant N as Notte browser
  participant B as ParaBank test bank
  participant M as Primitive
  participant T as traceroot
  U->>P: pay the electric bill
  P->>A: webhook request
  A->>U: Approve 42.50 USD to Bay Power and Light?
  U->>A: yes
  A->>A: policy check (cap 50 USD, allowlist, idempotent)
  A->>N: open bill pay, fill payee + amount
  N->>B: submit payment
  B-->>N: confirmation (or timeout)
  A->>B: read account history, find one matching debit
  A->>M: send verified receipt with transaction ID
  M-->>U: receipt email
  A-->>T: full trace, replayable for the judges` },
  { title: 'Trust: timeout recovery and no double pay', code: `flowchart TD
  S[Approved invoice bay-power-2026-12] --> I{Invoice already<br/>reserved?}
  I -- yes --> Ret[Return existing status / receipt]
  I -- no --> C{Amount within 50 USD cap<br/>and payee allowed?}
  C -- no --> D[Deny · zero submissions]
  C -- yes --> Sub[Submit once via Notte]
  Sub --> OK{Confirmation<br/>received?}
  OK -- yes --> Paid[Paid + Primitive receipt]
  OK -- lost or timeout --> H[Check account history]
  H --> One{Exactly one new<br/>matching debit?}
  One -- yes --> Paid
  One -- no --> Un[Payment unconfirmed · block resubmit]` },
  { title: 'How this board works', code: `flowchart LR
  subgraph Each teammate browser
    UI[Kanban UI] <--> IDB[(IndexedDB<br/>offline-first)]
  end
  IDB <-- "push dirty docs / pull since rev<br/>every 2 s, last write wins" --> CF[Cloudflare tunnel<br/>public https URL]
  CF <--> SV[Node sync server<br/>kanban/server.cjs]
  SV <--> F[(kanban/data/board.json)]
  UI -- Auto-plan --> AP[HLFET list scheduler<br/>3 parallel lanes]
  AP --> UI` },
].map((d, i) => ({ id: 'D' + (i + 1), type: 'diagram', order: i, createdAt: now + i, updatedAt: now, ...d }));

const r = await fetch(BASE + '/api/sync', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ since: 0, docs: [settings, ...cards, ...diagrams] }),
});
const j = await r.json();
console.log(r.status, 'rev', j.rev, 'docs', j.docs.length);
