// Seeds the shared board: settings, the Caffeine-Crew task cards, and Mermaid diagrams.
// Usage: node kanban/seed.mjs [http://127.0.0.1:8787]
const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const now = Date.now();

const settings = {
  id: '_settings', type: 'settings', title: 'Caffeine-Crew · Pay the Bill',
  start: '13:45', demo: '14:30', cutoff: '17:00',
  members: [
    { id: 'A', name: 'Teammate 1', skills: ['agent', 'devops'], color: '#1a73e8' },
    { id: 'B', name: 'Manoj', skills: ['backend', 'agent'], color: '#188038' },
    { id: 'C', name: 'Teammate 3', skills: ['frontend', 'pitch', 'backend'], color: '#c5221f' },
  ],
};

// [id, title, desc, est, deps, skill, priority, phase, owner]
const T = [
  ['T1', 'Keys, doctor, app running', 'TIMEBOX 5m. .env is already filled. Run ./run.sh doctor until everything is live, then npm run dev. Ask for help at once if it fails.', 5, [], 'devops', 'P0', 'demo', 'A'],
  ['T2', 'Save ParaBank login profile', 'npm run connect -- pay-electric-bill. Register a fictional ParaBank user, then Save login (lib/notte.ts).', 10, ['T1'], 'agent', 'P0', 'demo', 'A'],
  ['T3', 'Paid run inside smol + trace link', 'TIMEBOX 10m. ./smol/run.sh pay-electric-bill. Approve on phone, confirm the debit in ParaBank, save the traceroot trace URL.', 10, ['T2'], 'devops', 'P0', 'demo', 'A'],
  ['T4', 'Pin invoice, $50 cap, payee allowlist', 'bay-power-2026-12 / $42.50 in lib/agent/chores.ts. MAX_PER_PAYMENT_USD=50, ALLOWED_PAYEES. Add a $50.01 denial case to tests/policy.test.ts. TIMEBOX 10m.', 10, [], 'backend', 'P0', 'demo', 'B'],
  ['T5', 'Photon request + approval', 'Tunnel the app, set APP_URL/APP_TOKEN, webhook at app/api/photon. Text "pay the electric bill" then "yes <id>". TIMEBOX 20m: if it is not working by then, switch to the web Approve fallback on the phone.', 20, ['T1'], 'backend', 'P0', 'demo', 'C'],
  ['T6', 'Primitive verified receipt email', 'After verify in lib/agent/run.ts, scrape the ParaBank transaction ID and email amount, payee and ref via lib/adapters/primitive.ts. TIMEBOX 15m: if the txn scrape fails, send the receipt with the run ID and fix it later.', 15, ['T1'], 'backend', 'P0', 'demo', 'B'],
  ['T7', '90-second demo script', 'Right after the dry run, using what worked. Before / during / after beats: sandbox + cap, live browser, receipt, trace replay. Decide who drives and who holds the phone.', 10, ['T8'], 'pitch', 'P0', 'polish', 'C'],
  ['T8', '2:20 dry run = DEMO READY (all three)', 'Timed fresh run: phone → Notte → receipt → traceroot. Log anything that breaks. This card being Done means the demo works.', 10, ['T3', 'T4', 'T5', 'T6'], 'pitch', 'P0', 'demo', 'C'],
  ['T9', 'Record backup demo video', 'Screen-record the working 2:30 run with keys hidden, as insurance.', 15, ['T8'], 'pitch', 'P1', 'polish', 'A'],
  ['T10', 'UI: bill, cap, status, txn ref', 'Show the bill card, $50 cap, live status and verified reference in app/page.tsx.', 30, ['T6'], 'frontend', 'P1', 'polish', 'C'],
  ['T11', 'Idempotent invoice record', 'Reserve invoice + pending attempt in lib/store.ts before submit. Repeats return the existing status. Tests in tests/approvals.test.ts.', 30, ['T4'], 'backend', 'P1', 'polish', 'B'],
  ['T12', 'Timeout recovery via account history', 'Read-only history tool in lib/agent/tools.ts. Drop the checkout response after submit; Paid only on exactly one matching debit, else "Payment unconfirmed".', 45, ['T11'], 'agent', 'P1', 'polish', 'A'],
  ['T13', 'Before/after eval scorecard', 'TEAM-PLAN.md scenarios + npm run eval -- pay-electric-bill 3 (raise MAX_DAILY_USD). Save both trace links and the lesson used.', 30, ['T12'], 'agent', 'P1', 'polish', 'B'],
  ['T14', 'personal-agent-bench scores', 'Harbor + traceroot plugin. Report public 14 and held-out 6 (released 3:45) separately.', 45, ['T3'], 'agent', 'P2', 'polish', 'A'],
  ['T15', 'README + submission copy', 'README.md: name, one-liner, tools, containment (smol allowlist, --credential), eval numbers. Scan for keys.', 25, ['T13'], 'pitch', 'P0', 'submit', 'C'],
  ['T16', '4:30 rehearsal + final video', '3-minute pitch mapped to the 5 criteria. Record phone approval, lost confirmation, single debit, receipt.', 30, ['T12', 'T13'], 'pitch', 'P0', 'submit', 'C'],
  ['T17', 'Submit on BuilderBase by 4:50', 'Repo link with judge access, video or live URL, tools, containment, bench field.', 15, ['T15', 'T16'], 'pitch', 'P0', 'submit', 'C'],
];
const cards = T.map(([id, title, desc, est, deps, skill, priority, phase, assignee], i) => ({
  id, type: 'card', title, desc, est, deps, skill, priority, phase, assignee,
  status: 'backlog', lock: false, createdAt: now + i, updatedAt: now,
}));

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
