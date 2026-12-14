#!/usr/bin/env bash
# One entrypoint for the Personal Agents Hackathon boilerplate.
#
#   ./run.sh                 prod in Docker: build, start, print the URL
#   ./run.sh dev             live-reload dev stack (bind-mounted source)
#   ./run.sh local           no Docker: npm install + build + start
#   ./run.sh stop            stop the Docker stack
#   ./run.sh logs            follow the app logs
#   ./run.sh doctor          check keys; shows which sponsors are live vs mocked
#   ./run.sh test            unit tests
#   ./run.sh chore <id>      run one chore from the terminal (approve with y/N)
#   ./run.sh connect <id>    print a live-view URL to log in; saves the profile
#   ./run.sh eval <id> <n>   run a chore n times; shows success, steps, time, lessons
#   ./run.sh eval-offline    the bill-pay before/after eval in Docker, no network (same as ./eval.sh)
#   ./run.sh cli <args...>   any npm script, e.g. ./run.sh cli run test:live
#
# Required keys for a live run: NOTTE_API_KEY and OPENAI_API_KEY (or LLM_BASE_URL + LLM_API_KEY).
# With no keys the app still starts and mocks approvals and messages.

set -euo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-3000}"
# Load .env so PORT and the compose file agree with the app.
if [ -f .env ]; then set -a; . ./.env; set +a; PORT="${PORT:-3000}"; fi

have_docker() { command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; }

ensure_env() {
  if [ ! -f .env ]; then
    cp .env.example .env
    echo "Wrote .env from .env.example. Add NOTTE_API_KEY and OPENAI_API_KEY for a live run."
  fi
}

url() { echo "http://localhost:${PORT}"; }

cmd="${1:-prod}"
shift || true

case "$cmd" in
  prod|"")
    ensure_env
    if have_docker; then
      docker compose up -d --build
      echo "App: $(url)   (stop: ./run.sh stop)"
    else
      echo "No Docker daemon. Falling back to ./run.sh local."
      exec "$0" local
    fi
    ;;

  dev)
    ensure_env
    if have_docker; then
      docker compose -f docker-compose.dev.yml up
    else
      echo "No Docker daemon. Falling back to a local dev server."
      npm install --no-audit --no-fund
      exec npm run dev
    fi
    ;;

  local)
    ensure_env
    npm install --no-audit --no-fund
    npm run build
    echo "App: $(url)"
    exec npm start
    ;;

  stop)   have_docker && docker compose down || echo "No Docker daemon." ;;
  logs)   have_docker && docker compose logs -f app || echo "No Docker daemon." ;;

  doctor) exec npm run doctor ;;
  test)   exec npm test ;;

  chore)
    [ $# -ge 1 ] || { echo "usage: ./run.sh chore <chore-id>"; exit 1; }
    exec npm run chore -- "$@"
    ;;

  connect)
    [ $# -ge 1 ] || set -- pay-electric-bill
    exec npm run connect -- "$@"
    ;;

  eval)
    [ $# -ge 1 ] || set -- pay-electric-bill 3
    exec npm run eval -- "$@"
    ;;

  eval-offline) exec ./eval.sh "$@" ;;

  cli)    exec npm "$@" ;;
  smol)   exec ./smol/run.sh "$@" ;;

  -h|--help|help) sed -n '2,20p' "$0" ;;

  *)
    echo "Unknown command: $cmd"
    sed -n '2,20p' "$0"
    exit 1
    ;;
esac
