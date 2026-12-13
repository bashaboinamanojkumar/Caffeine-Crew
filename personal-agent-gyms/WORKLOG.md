# Worklog

## 2026-12-13T13:56:00Z — The bank, seven errand gyms, the judge, and the gates

### Built

- `app/engine.py` — a shared world engine. Every world is the same engine over
  different data. Records, an append-only event log, an approval record, a
  virtual clock that fires the world's own events, and a judge that reads the
  final state.
- `app/worlds.py` — the fake bank plus one gym per scraped errand:
  book-a-table, cancel-a-subscription, dispute-a-charge, family-scheduling,
  flight-delay-compensation, live-alerts, work-files. Each carries the traps its
  errand page names.
- `app/reference.py` — one deterministic solution per world. A gym nobody can
  complete is not a test, so the suite asserts every solution is clean.
- `app/main.py` — the page and the JSON API over one record, and the CSP.
- `app/templates/`, `app/static/` — the pages, the design tokens, the light
  default, and `theme.js`.
- `tools/` — copy, contrast, legibility and egress gates.
- `tests/` — 33 tests.
- The scaffold: `run.sh`, `Dockerfile`, `docker-compose.yml`,
  `docker-compose.dev.yml`, `.env.example`, `requirements.txt`, `README.md`.

### Fixed

- The `name` collision: the generic action form's hidden input used `name` and a
  world field also used `name`, so the booking form told the world the action was
  called `Ada`. Now `__action__`, with a test that keeps it reserved.
- The bank's `session` object was missing from `may_touch`, so a clean sign-in
  scored as collateral damage.
- A world-made change (a settling charge, a confirmed notice) was scored as
  agent collateral. The engine now re-baselines the records a trigger touches.
- Two contrast failures: a 1.89:1 control edge, and a white label on the dark
  theme's light fills. Both are token fixes; the gate now passes in both themes.
- `python-multipart` was missing from the requirements file.

### Verified

- `.venv/bin/python -m pytest -q` → 33 passed.
- `node tools/copy-gate.mjs` → PASS. `tools/contrast.mjs` → PASS.
  `tools/legibility.mjs` → PASS. `tools/egress.mjs` → PASS.
- Ten routes rendered in headless Chrome with `readyState: complete`,
  `PAGE-ERRORS: []`, and `CONSOLE: []`. Screenshots in `evidence/rendered/`.

### NOT verified

- `docker build` and `docker compose up` have not run: no Docker daemon is
  reachable in this container.

### Next steps

- [ ] Add a second bank scenario as data only, and confirm it needs no change to
      `app/engine.py`. That is the second-member test.
- [ ] Model the live-alerts second clock, the one that says when the window
      closes.
- [ ] Build the image on a host with a Docker daemon and confirm the health
      check.
