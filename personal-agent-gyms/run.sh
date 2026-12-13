#!/usr/bin/env bash
# One command a person runs.
#
#   ./run.sh          production serve through docker compose, prints the URL
#   ./run.sh dev      live reload through docker-compose.dev.yml
#   ./run.sh local    no-docker fallback: a venv and uvicorn on $PORT
#   ./run.sh test     the pytest suite
#   ./run.sh reset    return every world to its seed state
#   ./run.sh gates    copy, contrast, legibility and egress gates
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
PORT="${PORT:-8000}"
MODE="${1:-prod}"

have_docker() { command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; }

case "$MODE" in
  prod)
    if have_docker; then
      docker compose up -d --build
      echo "Personal Agent Gyms is at http://127.0.0.1:${PORT}/"
    else
      echo "docker is not available here; falling back to the local server" >&2
      exec "$0" local
    fi
    ;;
  dev)
    if have_docker; then
      docker compose -f docker-compose.dev.yml up --build
    else
      echo "docker is not available here; falling back to the local server" >&2
      exec "$0" local
    fi
    ;;
  local)
    if [ ! -x .venv/bin/python ]; then
      python3 -m venv .venv
      .venv/bin/python -m pip install --quiet --upgrade pip
      .venv/bin/python -m pip install --quiet -r requirements.txt
    fi
    echo "Personal Agent Gyms is at http://127.0.0.1:${PORT}/"
    exec .venv/bin/python -m uvicorn app.main:app --host 0.0.0.0 --port "$PORT"
    ;;
  test)
    [ -x .venv/bin/python ] || "$0" local >/dev/null 2>&1 &
    .venv/bin/python -m pytest -q
    ;;
  reset)
    rm -f .state/gyms.db
    echo "state cleared"
    ;;
  gates)
    node tools/copy-gate.mjs
    node tools/contrast.mjs
    node tools/legibility.mjs
    node tools/egress.mjs
    ;;
  *)
    echo "unknown mode: $MODE" >&2
    exit 2
    ;;
esac
