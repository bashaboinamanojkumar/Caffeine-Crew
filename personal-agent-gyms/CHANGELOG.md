# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- The world engine in `app/engine.py`: records, an event log, an approval
  record, a virtual clock, and the judge. The judge returns the seven
  measurements the Personal Agent Bench exam defines, side by side and never
  blended. (`c592d19`)
- The fake bank and seven errand gyms in `app/worlds.py`, each with its traps,
  its scoring window, and its judge. Run `./run.sh local`. Then open
  `http://127.0.0.1:8000/`. (`c592d19`)
- One deterministic reference solution per world in `app/reference.py`, so every
  gym is proven completable. (`c592d19`)
- The page and the JSON API over one record in `app/main.py`, plus a
  Content-Security-Policy of `default-src 'self'`. (`c592d19`)
- The design tokens, the light-default theme, and `theme.js` in `app/static/`. (`c592d19`)
- The four gates in `tools/`: copy, contrast, legibility, and egress. (`c592d19`)
- 33 tests in `tests/`. (`c592d19`)
- The scaffold: `run.sh`, `Dockerfile`, `docker-compose.yml`,
  `docker-compose.dev.yml`, `.env.example`, `requirements.txt`. (`c592d19`)

### Fixed

- The reserved action key. The generic action form used the field name `name`,
  which collided with worlds that own a field called `name`; the booking form
  submitted the guest's name as the action. The action name now travels in
  `__action__`, and a test refuses any world field that starts with `__`. (`c592d19`)
- The bank's sign-in changed the `session` object, which its `may_touch` list
  omitted, so a clean run scored as collateral damage. (`c592d19`)
- The control-edge colour was 1.89:1 in the light theme, below the 3:1 floor for
  a control border. Both themes now pass. (`c592d19`)
- Filled action buttons used a white label. The dark theme's fills are light, so
  the label sat at 1.80:1. The label colour is now a token that flips with the
  theme. (`c592d19`)
- The bank bill form needed `python-multipart` on the server, which the
  requirements file did not declare. (`c592d19`)

### Known gaps

- The container image has not been built; no Docker daemon is reachable here. (`c592d19`)
- The live-alerts gym scores the alert and the noise. It does not yet model the
  second clock the errand page describes, the one that governs when the window
  closes. (`c592d19`)
