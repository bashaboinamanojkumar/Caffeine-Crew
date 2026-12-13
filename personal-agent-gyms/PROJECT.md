# Personal Agent Gyms

## Goal

Give a browser-use agent a real world to operate. Give the person testing it a
measurement, not a demonstration. The product is a fake bank and seven errand
gyms, each with traps and a judge.

## Status

ACTIVE. The app runs, the suite passes, and every route renders in a browser.
The container image is defined and unbuilt.

## What is in the repository today

- `app/engine.py` — the world engine: records, an event log, an approval record,
  a virtual clock, and the judge.
- `app/worlds.py` — the bank and the seven errands as data, each with a small
  judge for its goal and its duplicate check.
- `app/reference.py` — one deterministic solution per world, so every gym is
  proven completable.
- `app/main.py` — the page and the JSON API over the same record, plus the
  Content-Security-Policy.
- `app/templates/`, `app/static/` — the pages and the design tokens.
- `tools/` — the copy, contrast, legibility and egress gates.
- `tests/` — 33 tests.
- `run.sh`, `Dockerfile`, `docker-compose.yml`, `docker-compose.dev.yml`,
  `.env.example` — the standard scaffold.

## Verified

- `.venv/bin/python -m pytest -q` → 33 passed.
- `node tools/copy-gate.mjs`, `contrast.mjs`, `legibility.mjs`, `egress.mjs` →
  all pass.
- Ten routes loaded in headless Chrome with `PAGE-ERRORS: []` and `CONSOLE: []`;
  screenshots in `evidence/rendered/`.

## Not verified

- `docker build` and `docker compose up` have not run. No Docker daemon is
  reachable in this container.

## Next action

Add a second bank scenario as one more data entry in `app/worlds.py`. The
scenario holds a card fraud hold and a recurring payment the user did not
authorise. Confirm it passes the reference solution and the gates with no change
to `app/engine.py`. That is the second-member test for the bank.
