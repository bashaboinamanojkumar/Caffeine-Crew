#!/usr/bin/env bash
# The bill-pay eval, in Docker. Nothing to install but Docker: no Node, no npm, no keys.
# The container runs with --network none: the real runner and trust gate, a scripted model and a
# fake ParaBank whose ledger is the grader (evals/bill-pay/). Results: evals/bill-pay/RESULTS.md.
#
#   ./eval.sh           the 6 cases on this checkout ("after")
#   ./eval.sh before    the same cases on lib/ from before the fix (main 9d1ff0e), via git archive
#   ./eval.sh both      before, then after: the before/after table for the pitch
#   ./eval.sh bench     personal-agent-bench payment traps (bills, checkouts) replayed offline: not a bench score
#   ./eval.sh robust    robustness-30: 30 harder trust-gate cases (injection, tampering, retries, auth, limits, UI, ambiguity)
#   ./eval.sh test      every unit test, same container
set -euo pipefail
cd "$(dirname "$0")"

IMAGE="${EVAL_IMAGE:-caffeine-crew-test:latest}"
BEFORE_REF="${BEFORE_REF:-9d1ff0e}"
mode="${1:-after}"
case "$mode" in -h|--help|help) sed -n '2,12p' "$0"; exit 0 ;; esac

command -v docker >/dev/null && docker info >/dev/null 2>&1 || { echo "Docker isn't running. Start Docker Desktop and try again."; exit 1; }
echo "Building the test image (first time takes a minute)..."
docker build -q --target test -t "$IMAGE" . >/dev/null

# Run the eval in a throwaway container. Prints the markdown table; on failure, the test output too.
eval_in_docker() {
  local label="$1"; shift
  echo; echo "== ${label}"
  docker run --rm --network none -e EVAL_FILE="${EVAL_FILE:-tests/eval-billpay.test.ts}" "$@" "$IMAGE" sh -c '
    EVAL_REPORT=/tmp/eval.md ./node_modules/.bin/vitest run "$EVAL_FILE" --reporter=dot >/tmp/log 2>&1; s=$?
    cat /tmp/eval.md 2>/dev/null || tail -40 /tmp/log
    exit $s'
}

before() {
  command -v git >/dev/null || { echo "\"before\" needs git, to fetch lib/ at ${BEFORE_REF}."; exit 1; }
  local tmp; tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' RETURN
  git archive "$BEFORE_REF" lib | tar -x -C "$tmp"
  # Expected to fail some cases: that is the point of the "before" column.
  eval_in_docker "before: lib/ at ${BEFORE_REF}" -v "$tmp/lib:/app/lib:ro" || true
}

case "$mode" in
  after)  eval_in_docker "after: this checkout" ;;
  before) before ;;
  both)   before; eval_in_docker "after: this checkout" ;;
  bench)  EVAL_FILE=tests/eval-bench-traps.test.ts eval_in_docker "personal-agent-bench payment traps, offline (not a bench score)" ;;
  robust) EVAL_FILE=tests/eval-robust.test.ts eval_in_docker "robustness-30, offline (docs/robustness-30.md)" ;;
  test)   docker run --rm --network none "$IMAGE" ;;
  *)      sed -n '2,12p' "$0"; exit 1 ;;
esac
