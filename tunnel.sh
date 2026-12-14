#!/usr/bin/env bash
# Put the locally running app (./run.sh) on a public HTTPS URL through a Cloudflare quick tunnel.
#
#   ./tunnel.sh            tunnel to http://localhost:$PORT (3000) and print https://<random>.trycloudflare.com
#   ./tunnel.sh --help     this text
#
# Refuses to start unless APP_TOKEN is set and the running app asks for it: a tunnel makes the app public.
# Log in once at https://<tunnel>/?token=<APP_TOKEN>. Open by design, with no token: /gym/* (fake money),
# /slides/, /api/health, and the webhooks (/api/photon/, /api/primitive/, /api/voice/), which check signatures.
# Uses a host `cloudflared` if one is installed, else the official cloudflare/cloudflared image in Docker.
# A quick tunnel gets a new URL every start. For a fixed hostname, use a named tunnel (see README).
set -euo pipefail
cd "$(dirname "$0")"

case "${1:-}" in
  -h|--help|help) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  "") ;;
  *) echo "Unknown argument: $1 (try ./tunnel.sh --help)" >&2; exit 2 ;;
esac

if [ -f .env ]; then set -a; . ./.env; set +a; fi
PORT="${PORT:-3000}"
LOCAL="http://localhost:${PORT}"

if [ -z "${APP_TOKEN:-}" ]; then
  echo "Refusing to start: APP_TOKEN is not set. A tunnel makes the app public to anyone with the URL." >&2
  echo "Set APP_TOKEN in .env (for example: openssl rand -hex 16), restart the app with ./run.sh, then run ./tunnel.sh again." >&2
  exit 1
fi

command -v curl >/dev/null 2>&1 || { echo "./tunnel.sh needs curl to check the app first." >&2; exit 1; }
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "${LOCAL}/" || true)"
case "$code" in
  401) ;; # the app is up and asks for the token
  000|"") echo "Nothing answers on ${LOCAL}. Start the app first: ./run.sh" >&2; exit 1 ;;
  *) echo "Refusing to start: the app on ${LOCAL} did not ask for a token (HTTP ${code})." >&2
     echo "It was probably started before APP_TOKEN was set. Restart it: ./run.sh stop && ./run.sh" >&2
     exit 1 ;;
esac

if command -v cloudflared >/dev/null 2>&1; then
  run=(cloudflared tunnel --no-autoupdate --url "$LOCAL")
elif command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  # host.docker.internal is the host from inside the container (host-gateway makes it work on Linux too).
  run=(docker run --rm --add-host=host.docker.internal:host-gateway cloudflare/cloudflared:latest
       tunnel --no-autoupdate --url "http://host.docker.internal:${PORT}")
else
  echo "Needs Docker (or cloudflared on this machine). Start Docker Desktop and try again." >&2
  exit 1
fi

mkdir -p .data
log=.data/tunnel.log
echo "Starting a Cloudflare quick tunnel to ${LOCAL} (full log: ${log}, stop: Ctrl-C)..."
shown=""
"${run[@]}" 2>&1 | while IFS= read -r line; do
  printf '%s\n' "$line" >>"$log"
  url="$(printf '%s' "$line" | grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' || true)"
  if [ -n "$url" ] && [ -z "$shown" ]; then
    shown=1
    echo
    echo "Public URL: ${url}"
    echo "Log in once: ${url}/?token=<APP_TOKEN from .env>"
    echo "For messages, webhooks and Notte's cloud browser to use it: set APP_URL=${url} in .env and run ./run.sh again."
    echo
  elif printf '%s' "$line" | grep -q ' ERR '; then
    printf '%s\n' "$line" >&2
  fi
done
