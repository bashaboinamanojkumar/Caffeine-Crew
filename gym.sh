#!/usr/bin/env bash
# Bay Bank, our demo bank (fake money), served by the app at /gym/bank. Needs Docker and curl, no npm.
#
#   ./gym.sh                 start the app in Docker (same as ./run.sh) and print the gym URL and demo login
#   ./gym.sh reset [URL]     wipe the gym and put the seeded demo customer back (local by default)
#   ./gym.sh empty [URL]     wipe the gym with no demo customer
#   ./gym.sh ledger [URL]    print every bill payment the bank booked (what graders read)
#   ./gym.sh scenario "otp=1&dup=warn" [URL]   knobs for every new browser session (e.g. the agent's), "" for none
#   ./gym.sh test            the gym tests, in the Docker test image
#   ./gym.sh knobs           list the scenario knobs
#
# URL defaults to $GYM_URL, else http://localhost:$PORT (3000). Example for the deploy:
#   ./gym.sh reset https://personal-agent-1a30cb8fe807.apps.smolmachines.com
# Reset needs the app token when the app has one: APP_TOKEN locally, SMOL_APP_TOKEN for the smol deploy (both read from .env).
set -euo pipefail
cd "$(dirname "$0")"

if [ -f .env ]; then set -a; . ./.env; set +a; fi
PORT="${PORT:-3000}"
cmd="${1:-up}"
shift || true
knobs=""
if [ "$cmd" = scenario ]; then knobs="${1:-}"; shift || true; fi
base="${1:-${GYM_URL:-http://localhost:${PORT}}}"
base="${base%/}"
gym="${base}/gym/bank"

token_for() {
  case "$1" in
    http://localhost*|http://127.0.0.1*) echo "${APP_TOKEN:-}" ;;
    *smolmachines.com*) echo "${SMOL_APP_TOKEN:-${APP_TOKEN:-}}" ;;
    *) echo "${APP_TOKEN:-}" ;;
  esac
}

post() {
  local token; token="$(token_for "$base")"
  local auth=()
  [ -n "$token" ] && auth=(-H "Authorization: Bearer ${token}")
  curl -fsS -X POST ${auth[@]+"${auth[@]}"} "${gym}/api/$1" || { echo; echo "Failed at ${gym}. Is the app up? On a deploy, is the app token in .env?"; exit 1; }
  echo
}
reset() { post "reset?seed=$1"; }

case "$cmd" in
  up)
    ./run.sh prod
    echo "Bay Bank: http://localhost:${PORT}/gym/bank   demo login: demo / demo1234   knobs: http://localhost:${PORT}/gym/bank/help"
    ;;
  reset) reset 1; echo "Bay Bank reset at ${gym}. Demo login: demo / demo1234" ;;
  empty) reset 0; echo "Bay Bank emptied at ${gym}." ;;
  ledger) curl -fsS "${gym}/api/ledger"; echo ;;
  scenario) post "scenario?${knobs}&otp=&check=&fail=&drop=&expire=&dup=&tamper=&slow=" ;;
  test)
    command -v docker >/dev/null && docker info >/dev/null 2>&1 || { echo "Docker isn't running. Start Docker Desktop and try again."; exit 1; }
    IMAGE="${EVAL_IMAGE:-caffeine-crew-test:latest}"
    echo "Building the test image (first time takes a minute)..."
    docker build -q --target test -t "$IMAGE" . >/dev/null
    docker run --rm --network none "$IMAGE" ./node_modules/.bin/vitest run tests/gym.test.ts
    ;;
  knobs) sed -n '/^\/\/ Scenario knobs/,/^\/\/ State lives/p' lib/gym/bank.ts | sed 's#^// ##' ;;
  -h|--help|help) sed -n '2,14p' "$0" ;;
  *) sed -n '2,14p' "$0"; exit 1 ;;
esac
