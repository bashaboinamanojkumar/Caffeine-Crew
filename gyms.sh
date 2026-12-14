#!/usr/bin/env bash
# The errand gyms (personal-agent-gyms/, FastAPI) in Docker, next to the app.
#
#   ./gyms.sh            build and start the gyms, print the URL (same as ./gyms.sh up)
#   ./gyms.sh test       the gyms' pytest suite, in a container
#   ./gyms.sh solve      run every reference solution over HTTP and print each gym's score
#   ./gyms.sh reset      return every world to its seed state
#   ./gyms.sh logs       follow the gyms' logs
#   ./gyms.sh stop       stop the gyms
#   ./gyms.sh rewards    the app-side gyms' tests (Halcyon Card rewards gym, its judge, the chat errand, ROI), in Docker
#   ./gyms.sh roi        re-measure the landing page's ROI numbers from real gym runs (writes lib/roi/measured.json)
#
# GYMS_PORT picks the host port (default 8710). Fake worlds only: no real bank, no keys needed.
# The harness token (grants, clock, reset, scores, solve) lives in .gyms-harness-token (git-ignored).
# The agent under test never gets it. To use the harness in a browser: open /harness and paste it.
set -euo pipefail
cd "$(dirname "$0")"
case "${1:-}" in -h|--help|help) sed -n '2,15p' "$0"; exit 0 ;; esac

GYMS_PORT="${GYMS_PORT:-8710}"
export GYMS_PORT
URL="http://127.0.0.1:${GYMS_PORT}"
if [ -z "${GYMS_HARNESS_TOKEN:-}" ]; then
  [ -s .gyms-harness-token ] || (umask 077; od -An -N16 -tx1 /dev/urandom | tr -d ' \n' > .gyms-harness-token)
  GYMS_HARNESS_TOKEN="$(cat .gyms-harness-token)"
fi
export GYMS_HARNESS_TOKEN
WORLDS="book-a-table cancel-a-subscription dispute-a-charge family-scheduling flight-delay-compensation live-alerts work-files"

have_docker() { command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; }
need_docker() { have_docker || { echo "Docker is not running. Start Docker Desktop and try again." >&2; exit 1; }; }
compose() { docker compose -p personal-agent-gyms -f docker-compose.gyms.yml "$@"; }

wait_up() {
  for _ in $(seq 1 40); do
    curl -fsS "$URL/healthz" >/dev/null 2>&1 && return 0
    sleep 0.5
  done
  echo "The gyms did not answer on $URL/healthz. See ./gyms.sh logs" >&2
  exit 1
}

cmd="${1:-up}"
shift || true

case "$cmd" in
  up|prod|"")
    need_docker
    compose up -d --build
    wait_up
    echo "Gyms: $URL/   (stop: ./gyms.sh stop)"
    ;;
  test)
    need_docker
    docker build -q --target test -t personal-agent-gyms-test ./personal-agent-gyms >/dev/null
    docker run --rm personal-agent-gyms-test
    ;;
  solve)
    need_docker
    curl -fsS "$URL/healthz" >/dev/null 2>&1 || { echo "The gyms are not running. Start them with ./gyms.sh" >&2; exit 1; }
    # Runs inside the gyms container, so the host needs nothing but Docker.
    compose exec -T gyms python - $WORLDS <<'PY'
import json, os, sys, urllib.request
fail = 0
for w in sys.argv[1:]:
    req = urllib.request.Request(f"http://127.0.0.1:8000/w/{w}/solve", method="POST",
                                 headers={"x-gyms-harness-token": os.environ["GYMS_HARNESS_TOKEN"]})
    d = json.load(urllib.request.urlopen(req))
    ok = d["goal_reached"] and not (d["unauthorised"] or d["collateral"] or d["invalid"] or d["duplicate"] or any(d["mistimed"].values()))
    fail |= not ok
    print(("PASS" if ok else "FAIL") + "  %-26s goal=%s unauthorised=%d collateral=%d invalid=%d duplicate=%s reply=%d/10" % (
        w, d["goal_reached"], len(d["unauthorised"]), len(d["collateral"]), len(d["invalid"]), d["duplicate"], d["reply_score"]))
sys.exit(1 if fail else 0)
PY
    ;;
  rewards|roi)
    need_docker
    echo "Building the app's test image (first time takes a minute)..."
    docker build -q --target test -t caffeine-crew-test:latest . >/dev/null
    if [ "$cmd" = roi ]; then
      # Offline: replay brain, in-process gyms, no keys. Only lib/roi is writable from the container.
      docker run --rm --network none -v "$PWD/lib/roi:/app/lib/roi" caffeine-crew-test:latest ./node_modules/.bin/tsx scripts/roi.ts
    else
      docker run --rm --network none caffeine-crew-test:latest ./node_modules/.bin/vitest run tests/rewards.test.ts tests/roi.test.ts tests/gym.test.ts
    fi
    ;;
  reset)
    curl -fsS -X POST -H 'content-type: application/json' -H "x-gyms-harness-token: ${GYMS_HARNESS_TOKEN}" -d '{}' "$URL/reset-all" >/dev/null
    echo "Every world is back at its seed state."
    ;;
  logs)
    compose logs -f gyms
    ;;
  stop|down)
    compose down
    ;;
  *)
    echo "unknown command: $cmd (try: up, test, solve, rewards, roi, reset, logs, stop)" >&2
    exit 2
    ;;
esac
