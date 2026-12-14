#!/usr/bin/env bash
# Live check of the Notte vault (logins under the gear icon) in Docker: a throwaway vault, a made-up login,
# save / list / replace / resolve placeholders / delete, then the vault is deleted. About 12 vault API calls,
# no browser session and no model call. Needs NOTTE_API_KEY in .env; nothing else is passed to the container.
#
#   ./vault-check.sh
set -euo pipefail
cd "$(dirname "$0")"
case "${1:-}" in -h|--help|help) sed -n '2,6p' "$0"; exit 0 ;; esac

IMAGE="${EVAL_IMAGE:-caffeine-crew-test:latest}"
command -v docker >/dev/null && docker info >/dev/null 2>&1 || { echo "Docker isn't running. Start Docker Desktop and try again."; exit 1; }
if [ -z "${NOTTE_API_KEY:-}" ] && [ -f .env ]; then NOTTE_API_KEY="$(grep -E '^NOTTE_API_KEY=' .env | tail -1 | cut -d= -f2- | tr -d '"'"'"'')"; fi
[ -n "${NOTTE_API_KEY:-}" ] || { echo "Set NOTTE_API_KEY in .env first."; exit 1; }
export NOTTE_API_KEY

echo "Building the test image (first time takes a minute)..."
docker build -q --target test -t "$IMAGE" . >/dev/null
docker run --rm -e NOTTE_API_KEY "$IMAGE" ./node_modules/.bin/tsx scripts/vault-live.ts
