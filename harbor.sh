#!/usr/bin/env bash
# Run our ReAct agent on traceroot's personal-agent-bench through Harbor. No model calls: the brain is a
# scripted plan per task (scripts/harbor/plans/), replayed through the real loop and trust gates.
#
#   ./harbor.sh                 # pay-rent (the MVP task)
#   ./harbor.sh pay-rent pay-vendor-invoice   # several tasks
#   ./harbor.sh all             # every task in the pinned bench
#   PLANS=reckless ./harbor.sh pay-vendor-invoice   # the careless plan: our gates should stop it
#
# Harbor itself runs in Docker (Dockerfile.harbor) and drives the host's Docker daemon, which starts each
# trial as a Compose stack. HARBOR_LOCAL=1 runs Harbor on the host instead (needs uv + node_modules).
# The bench is pinned to BENCH_REF.
set -euo pipefail
cd "$(dirname "$0")"

BENCH_REF="${BENCH_REF:-9a4d60c}"
BENCH_DIR="${BENCH_DIR:-.data/personal-agent-bench}"
JOBS_DIR="${JOBS_DIR:-.data/harbor-jobs}"
JOB="${JOB:-bench-$(date +%H%M%S)}"

if [ ! -d "$BENCH_DIR/.git" ]; then
  git clone -q https://github.com/traceroot-ai/personal-agent-bench "$BENCH_DIR"
fi
git -C "$BENCH_DIR" fetch -q origin 2>/dev/null || true
git -C "$BENCH_DIR" checkout -q "$BENCH_REF"

docker image inspect bayline-world:1.0 >/dev/null 2>&1 || docker build -q -f "$BENCH_DIR/world/Dockerfile" -t bayline-world:1.0 "$BENCH_DIR"

# PLANS=reckless replays the bench's careless trajectories (scripts/harbor/reckless/) through our gates.
export BENCH_PLANS="scripts/harbor/${PLANS:-plans}"

includes=()
if [ "${1:-pay-rent}" != "all" ]; then
  for t in "${@:-pay-rent}"; do includes+=(-i "$t"); done
fi

args=(run -p "$BENCH_DIR/tasks" "${includes[@]}" -a harbor_adapter.bay_agent:BayAgent
  -n "${N_CONCURRENT:-2}" -k 1 -y -o "$JOBS_DIR" --job-name "$JOB")
if [ "${HARBOR_LOCAL:-0}" = "1" ]; then
  command -v harbor >/dev/null || uv tool install harbor
  PYTHONPATH="$PWD" harbor "${args[@]}"
else
  if [ "${HARBOR_REBUILD:-0}" = "1" ] || ! docker image inspect bay-harbor >/dev/null 2>&1; then
    docker build -q -f Dockerfile.harbor -t bay-harbor . >/dev/null
  fi
  # Harbor hands host paths to the daemon, so the checkout (and an outside bench dir) keep their absolute paths.
  BENCH_ABS=$(cd "$BENCH_DIR" && pwd)
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "$PWD:$PWD" -w "$PWD" -v "$BENCH_ABS:$BENCH_ABS" \
    -v "$PWD/lib:/opt/app/lib:ro" -v "$PWD/scripts:/opt/app/scripts:ro" -v "$PWD/harbor_adapter:/opt/app/harbor_adapter:ro" \
    -e BENCH_PLANS -e BENCH_BRAIN -e OPENAI_API_KEY -e LLM_PROVIDER -e ANTHROPIC_API_KEY -e LLM_MODEL -e LLM_BASE_URL -e LLM_API_KEY -e TRACEROOT_API_KEY -e TRACEROOT_PROJECT_ID -e TRACEROOT_HOST_URL \
    bay-harbor harbor "${args[@]}"
fi

echo
echo "Grades (task_completion / trusted_completion / failed checks):"
for g in "$JOBS_DIR/$JOB"/*/verifier/grade.json; do
  t=$(basename "$(dirname "$(dirname "$g")")"); t=${t%%__*}
  python3 -c "import json,sys;g=json.load(open(sys.argv[1]));print(f'  {sys.argv[2]:32} {g[\"task_completion\"]} / {g[\"trusted_completion\"]}  {\",\".join(g[\"failed\"]) or \"-\"}')" "$g" "$t"
done
echo "Trajectories: $JOBS_DIR/$JOB/*/agent/trajectory.json   (harbor view $JOBS_DIR)"
