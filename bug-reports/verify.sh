#!/usr/bin/env bash
# verify.sh — one command that proves both defects are real and both patches fix them.
#
# Run it from this package. It needs git, uv, and network access. It clones the benchmark into a
# temporary directory, shows the two failures, applies the two patches, and runs the tests. It
# leaves nothing behind.
#
#   ./verify.sh
#
# Override the base commit or the URL when needed:
#   BASE=deb7790 REPO_URL=https://github.com/traceroot-ai/personal-agent-bench ./verify.sh
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/traceroot-ai/personal-agent-bench}"
BASE="${BASE:-deb7790}"
HERE="$(cd "$(dirname "$0")" && pwd)"
PATCHES="$HERE/patches"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

command -v git >/dev/null || { echo "git is required"; exit 1; }
command -v uv  >/dev/null || { echo "uv is required (https://docs.astral.sh/uv/)"; exit 1; }

echo "== 1. clone $REPO_URL at $BASE =="
git clone -q "$REPO_URL" "$WORK/repo"
cd "$WORK/repo"
git checkout -q "$BASE"
uv sync -q

echo
echo "== 2. defect 1: make criteria =="
if make criteria >/tmp/verify-criteria.log 2>&1; then
  echo "UNEXPECTED: make criteria passed; the defect is not present"
  exit 1
fi
echo "PASS: make criteria fails before the fix"
grep -m1 -E "invalid choice|error" /tmp/verify-criteria.log || true

echo
echo "== 3. defect 2: a bare bayline build rewrites every task =="
uv run bayline build >/dev/null
changed="$(git status --short tasks | wc -l | tr -d ' ')"
# Count the committed task Dockerfiles, so the check survives a new task being added upstream.
expected="$(git ls-files 'tasks/*/environment/world/Dockerfile' | wc -l | tr -d ' ')"
echo "task files changed: $changed (expected $expected)"
if [ "$expected" = "0" ] || [ "$changed" != "$expected" ]; then
  echo "UNEXPECTED: expected $expected changed task files"
  exit 1
fi
git checkout -q -- tasks
echo "PASS: the bare build rewrites the committed tasks before the fix"

echo
echo "== 4. apply the two patches =="
# A fresh clone has no commit identity, so pass one to the am commits.
IDENT=(-c user.name=verify -c user.email=verify@example.invalid)
git "${IDENT[@]}" am "$PATCHES/0001-fix-criteria-subcommand.patch"
git "${IDENT[@]}" am "$PATCHES/0002-fix-world-image-default.patch"

echo
echo "== 5. verify the fixes =="
make criteria >/dev/null && echo "PASS: make criteria exits 0"
uv run bayline criteria >/dev/null && echo "PASS: bayline criteria exits 0"
uv run bayline status   >/dev/null && echo "PASS: bayline status alias exits 0"
uv run bayline build >/dev/null
if [ -z "$(git status --short tasks)" ]; then
  echo "PASS: bayline build leaves the committed tasks unchanged"
else
  echo "FAIL: bayline build still rewrites the tasks"
  exit 1
fi
uv run pytest -q tests/test_cli_criteria.py tests/test_cli_world_image.py

echo
echo "ALL PASS"
