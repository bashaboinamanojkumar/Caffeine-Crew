#!/usr/bin/env bash
# Deploy the web app and agent to a smol cloud machine and get a public HTTPS URL.
#
#   ./smol/cloud.sh              deploy: create the machine once, then upload, build and restart
#   ./smol/cloud.sh url          print the public URL
#   ./smol/cloud.sh open         open the URL in your browser, logged in (the token stays off screen)
#   ./smol/cloud.sh status       state, readiness and URL
#   ./smol/cloud.sh logs [n]     last n lines of the server log (default 100)
#   ./smol/cloud.sh exec <cmd>   run a shell command inside the machine
#   ./smol/cloud.sh stop|start   stop (disk kept, compute billing stops) or start again
#   ./smol/cloud.sh destroy      delete the machine and the credentials stored for it
#   ./smol/cloud.sh plan         show what deploy would send, secrets hidden; calls nothing
#
# Keys never enter the machine: each one is stored as a smol credential, and the guest sees only a
# placeholder that smol swaps for the real value on HTTPS requests to that key's API host.
# The URL is public, so the app is gated by APP_TOKEN (see proxy.ts). Webhooks stay open and check
# their own signatures.
#
# Needs curl, jq, and SMOL_CLOUD_TOKEN (or SMOL_MACHINES_API_KEY) in .env: an smk_ key from
# https://smolmachines.com/console -> API Keys.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] && { set -a; . ./.env; set +a; }

NAME="${SMOL_MACHINE_NAME:-personal-agent}"
API="${SMOL_CLOUD_URL:-https://api.smolmachines.com}"
TOKEN="${SMOL_CLOUD_TOKEN:-${SMOL_MACHINES_API_KEY:-}}"
IMAGE="${SMOL_IMAGE:-node:24-alpine}"
CPUS="${SMOL_CPUS:-2}"
MEMORY_MB="${SMOL_MEMORY_MB:-4096}"
PORT=3000
W=/workspace # persists across stop/start in a smol cloud machine

# Non-secret settings copied into the machine as plain env vars.
PASS_THROUGH="LLM_PROVIDER LLM_MODEL LLM_BASE_URL MAX_PER_PAYMENT_USD MAX_DAILY_USD ALLOWED_PAYEES
  APPROVAL_TIMEOUT_SEC TRACEROOT_HOST_URL TRACEROOT_ENABLED TRACEROOT_GIT_REPO TRACEROOT_GIT_REF
  PHOTON_PROJECT_ID PHOTON_SPACE_ID PHOTON_MOCK PRIMITIVE_FROM PRIMITIVE_MOCK NOTIFY_EMAIL
  NOTTE_VIEWPORT_WIDTH NOTTE_VIEWPORT_HEIGHT NOTTE_PROXY_COUNTRY NOTTE_PROXY_CITY
  OWNER_PHONE ELEVENLABS_AGENT_ID PHOTON_VOICE_NUMBER PHOTON_NUMBER"
# Secrets the app needs as real values: webhook signatures and the phone agent's secret are checked in
# the app, not sent anywhere. (The ElevenLabs API key stays off the machine: only setup-voice.ts uses it.)
PLAIN_SECRETS="PHOTON_WEBHOOK_SECRET PRIMITIVE_WEBHOOK_SECRET VOICE_LLM_SECRET ELEVENLABS_WEBHOOK_SECRET"

# The machine's own workload. It waits for the first build, then runs `next start` from the
# current release and restarts it whenever it exits, so a deploy restarts the server by killing it.
# The app's env is re-read from $W/app.env on every start.
SUPERVISOR="mkdir -p $W/data; while :; do
  if [ -e $W/current/.smol-built ]; then
    ( set -a; [ -f $W/app.env ] && . $W/app.env; set +a
      cd $W/current && exec node_modules/.bin/next start -H 0.0.0.0 -p $PORT ) >>$W/server.log 2>&1 &
    echo \$! >$W/server.pid; wait \$!; sleep 1
  else sleep 2; fi
done"

# Unpacks the uploaded source into a new release, installs, builds, and points $W/current at it.
BUILD="set -e; exec 2>&1
rel=$W/releases/\$(date +%Y%m%d%H%M%S); mkdir -p \$rel
tar -xzf $W/src.tgz -C \$rel; cd \$rel
export npm_config_cache=$W/.npm NEXT_TELEMETRY_DISABLED=1
echo '--- npm ci'; npm ci --no-audit --no-fund --loglevel=error
echo '--- next build'; npm run build
touch .smol-built; ln -sfn \$rel $W/current
cd $W/releases && ls -1t | tail -n +3 | xargs -r rm -rf
echo \"--- built \$rel\""

RESTART="[ -f $W/server.pid ] && kill \$(cat $W/server.pid) 2>/dev/null; true"

TMPD=$(mktemp -d); chmod 700 "$TMPD"
trap 'rm -rf "$TMPD"' EXIT

die() { echo "error: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is required"; }
host_of() { echo "$1" | sed -E 's#^[a-z]+://([^/:]+).*#\1#'; }
step() { printf '\n==> %s\n' "$*"; }

# --- API ----------------------------------------------------------------------------------------

# api METHOD PATH [curl args...]: sets CODE and BODY; returns 1 on an HTTP error.
# The token goes in a header file, so it never shows in the process list.
api() {
  local method=$1 path=$2 tries=0; shift 2
  while :; do
    rm -f "$TMPD/out"
    CODE=$(curl -sS -o "$TMPD/out" -w '%{http_code}' -X "$method" -H @"$TMPD/auth" "$@" "$API$path") || CODE=000
    BODY=$(cat "$TMPD/out" 2>/dev/null || true)
    case $CODE in
      429|502|503|504|000) tries=$((tries + 1)); [ "$tries" -lt 6 ] && { sleep 3; continue; } ;;
    esac
    break
  done
  case $CODE in 2??|3??) return 0 ;; *) return 1 ;; esac
}
api_json() { local m=$1 p=$2; api "$m" "$p" -H 'Content-Type: application/json' --data-binary @"$TMPD/req"; }
fail() { die "$1 (HTTP $CODE): $(jq -r '.detail // .title // empty' <<<"$BODY" 2>/dev/null || echo "$BODY")"; }

auth() {
  need curl; need jq
  [ -n "$TOKEN" ] || die "set SMOL_CLOUD_TOKEN in .env (an smk_ key from https://smolmachines.com/console)"
  printf 'Authorization: Bearer %s\n' "$TOKEN" >"$TMPD/auth"
}

find_machine() {
  api GET "/v1/machines?name=$NAME" || fail "list machines"
  ID=$(jq -r '.[0].id // empty' <<<"$BODY")
}
require_machine() { find_machine; [ -n "$ID" ] || die "no machine named $NAME; run ./smol/cloud.sh first"; }

# run CMD: run a shell command in the machine, print its output, return its exit code.
run() {
  jq -n --arg c "$1" '{command: $c, timeoutSeconds: 120}' >"$TMPD/req"
  api_json POST "/v1/machines/$ID/exec" || fail "exec"
  jq -j '.stdout' <<<"$BODY"; jq -j '.stderr' <<<"$BODY" >&2
  return "$(jq -r '.exitCode // 1' <<<"$BODY")"
}

# run_job CMD: run a long command as a job and stream its output until it ends.
run_job() {
  local job off=0 eof=false
  jq -n --arg c "$1" '{command: $c, timeoutSeconds: 1800}' >"$TMPD/req"
  api_json POST "/v1/machines/$ID/jobs" || fail "start job"
  job=$(jq -r '.id' <<<"$BODY")
  while [ "$eof" != true ]; do
    api GET "/v1/machines/$ID/jobs/$job/output?stream=stdout&offset=$off&wait=25" || fail "read job output"
    jq -j '.data' <<<"$BODY"
    off=$(jq -r '.nextOffset' <<<"$BODY"); eof=$(jq -r '.eof' <<<"$BODY")
  done
  api GET "/v1/machines/$ID/jobs/$job" || fail "read job"
  [ "$(jq -r '.exitCode' <<<"$BODY")" = 0 ] ||
    die "job $(jq -r '.state' <<<"$BODY") with exit $(jq -r '.exitCode' <<<"$BODY") $(jq -r '.lostReason // empty' <<<"$BODY")"
}

# Wait until the guest agent answers an exec (the port is not up yet on a first deploy).
wait_agent() {
  local i
  for i in $(seq 1 60); do
    jq -n '{command: "true", timeoutSeconds: 10}' >"$TMPD/req"
    if api_json POST "/v1/machines/$ID/exec" && [ "$(jq -r '.exitCode' <<<"$BODY")" = 0 ]; then return 0; fi
    case $CODE in 401|403|404|422) fail "exec" ;; esac # not a boot delay: stop now
    sleep 2
  done
  fail "machine did not come up"
}

machine_url() {
  api GET "/v1/machines/$ID" || fail "get machine"
  jq -r '.url // empty' <<<"$BODY"
}

# Wait for the machine to report ready with a URL, then for that URL to answer over the internet.
wait_url() {
  local i ready no_url=0
  URL=""
  for i in $(seq 1 90); do
    api GET "/v1/machines/$ID" || fail "get machine"
    ready=$(jq -r '.ready' <<<"$BODY"); URL=$(jq -r '.url // empty' <<<"$BODY")
    if [ "$ready" = true ] && [ -z "$URL" ]; then
      no_url=$((no_url + 1))
      if [ "$no_url" -ge 10 ]; then # this deployment has no public base URL: use a login-free port link
        api POST "/v1/machines/$ID/port-links" || fail "create port link"
        URL=$(jq -r --arg p "$PORT" '.urls[$p] // empty' <<<"$BODY")
      fi
    fi
    [ "$ready" = true ] && [ -n "$URL" ] && break
    sleep 2
  done
  [ -n "$URL" ] || die "server never answered on port $PORT; see ./smol/cloud.sh logs"
  local code
  for i in $(seq 1 30); do # any answer below 500 from the app is up (401 from its APP_TOKEN gate too)
    code=$(curl -s -o "$TMPD/page" -w '%{http_code}' --max-time 10 "$URL/" || true)
    if grep -q 'smolmachines login' "$TMPD/page" 2>/dev/null; then
      # smol's own login wall: "public": true on create is not applied, so open ingress explicitly.
      api POST "/v1/machines/$ID/public" || fail "turn on public ingress"
    else
      case $code in [1-4]??) return 0 ;; esac
    fi
    sleep 2
  done
  die "$URL does not answer yet; see ./smol/cloud.sh logs"
}

# --- What gets sent -----------------------------------------------------------------------------

# "ENV_VAR host" for every key that is set. Each becomes a smol credential bound to that host only.
cred_specs() {
  [ -n "${NOTTE_API_KEY:-}" ] && echo "NOTTE_API_KEY api.notte.cc"
  [ -n "${OPENAI_API_KEY:-}" ] && echo "OPENAI_API_KEY api.openai.com"
  [ -n "${ANTHROPIC_API_KEY:-}" ] && echo "ANTHROPIC_API_KEY api.anthropic.com"
  [ -n "${LLM_API_KEY:-}" ] && [ -n "${LLM_BASE_URL:-}" ] && echo "LLM_API_KEY $(host_of "$LLM_BASE_URL")"
  [ -n "${TRACEROOT_API_KEY:-}" ] && echo "TRACEROOT_API_KEY $(host_of "${TRACEROOT_HOST_URL:-https://app.traceroot.ai}")"
  [ -n "${PHOTON_API_KEY:-}" ] && echo "PHOTON_API_KEY api.photon.codes"
  [ -n "${PRIMITIVE_API_KEY:-}" ] && echo "PRIMITIVE_API_KEY api.primitive.dev"
  return 0
}
cred_name() { echo "$NAME-$(echo "$1" | tr 'A-Z_' 'a-z-')"; }

# app_token: the APP_TOKEN the cloud app is gated by. Generated and saved to .env on first deploy.
app_token() {
  APP_LOGIN_TOKEN="${SMOL_APP_TOKEN:-${APP_TOKEN:-}}"
  [ -n "$APP_LOGIN_TOKEN" ] && return 0
  [ "${1:-}" = generate ] || return 0
  # In CI a generated token would be lost with the runner and change on every deploy.
  [ -z "${CI:-}" ] || die "set SMOL_APP_TOKEN (or APP_TOKEN) in the CI environment"
  APP_LOGIN_TOKEN=$(openssl rand -hex 16 2>/dev/null || head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')
  printf '\n# Login token for the smol cloud app: ./smol/cloud.sh open logs you in with it.\nSMOL_APP_TOKEN=%s\n' \
    "$APP_LOGIN_TOKEN" >>.env
  echo "Generated SMOL_APP_TOKEN and saved it to .env. Your local app is not affected."
}

kv() { printf "%s='%s'\n" "$1" "$(printf '%s' "$2" | sed "s/'/'\\\\''/g")"; }

# write_app_env PUBLIC_URL [mask]: the env file the server starts with.
write_app_env() {
  local v mask=${2:-}
  {
    kv NODE_ENV production
    kv NEXT_TELEMETRY_DISABLED 1
    kv NOTTE_SDK_DISABLE_VERSION_CHECK 1
    kv DATA_DIR "$W/data"
    kv APP_URL "${SMOL_APP_URL:-${1:-}}"
    kv APP_TOKEN "${mask:-$APP_LOGIN_TOKEN}"
    for v in $PLAIN_SECRETS; do [ -n "${!v:-}" ] && kv "$v" "${mask:-${!v}}"; done
    for v in $PASS_THROUGH; do [ -n "${!v:-}" ] && kv "$v" "${!v}"; done
    true
  } >"$TMPD/app.env"
}

write_create_body() {
  local creds
  creds=$(cred_specs | while read -r var _; do cred_name "$var"; done | jq -R . | jq -s .)
  jq -n --arg name "$NAME" --arg image "$IMAGE" --argjson cpus "$CPUS" --argjson mem "$MEMORY_MB" \
    --argjson port "$PORT" --arg cmd "$SUPERVISOR" --argjson creds "$creds" --arg stop "${SMOL_AUTO_STOP_SECONDS:-}" '
    {name: $name,
     source: {type: "image", reference: $image},
     resources: {cpus: $cpus, memoryMb: $mem},
     network: {mode: "open"},
     ports: [{port: $port}],
     public: true,
     command: $cmd,
     credentials: $creds,
     labels: {app: "personal-agent"}}
    + (if $stop == "" then {} else {autoStopSeconds: ($stop | tonumber)} end)' >"$TMPD/req"
}

# The repo as git sees it (tracked plus new files, minus ignored ones like .env and node_modules).
pack_source() {
  git ls-files -co --exclude-standard | grep -vE '(^|/)[^/]*\.(pdf|mine)([.][^/]*)?$' |
    while IFS= read -r f; do [ -e "$f" ] && printf '%s\n' "$f"; done >"$TMPD/files"
  if grep -E '(^|/)\.env($|\.)' "$TMPD/files" | grep -vqE '(^|/)\.env\.example$'; then
    die "an .env file would be uploaded; check .gitignore"
  fi
  COPYFILE_DISABLE=1 tar -czf "$TMPD/src.tgz" -T "$TMPD/files"
}

upload() { # upload LOCAL_FILE GUEST_PATH MODE
  api PUT "/v1/machines/$ID/files/${2#/}?mode=$3" -H 'Content-Type: application/octet-stream' \
    --data-binary @"$1" || fail "upload $2"
}

# --- Commands -----------------------------------------------------------------------------------

[[ $NAME =~ ^[a-z0-9-]+$ ]] || die "SMOL_MACHINE_NAME must be lowercase letters, digits and hyphens"

deploy() {
  auth
  [ -n "${NOTTE_API_KEY:-}" ] || die "NOTTE_API_KEY is not set in .env"
  app_token generate

  step "Storing keys as smol credentials (the machine only ever sees placeholders)"
  local var host
  while read -r var host; do
    jq -n --arg v "$var" --arg h "$host" '{envVar: $v, hosts: [$h], value: env[$v]}' >"$TMPD/req"
    api_json PUT "/v1/credentials/$(cred_name "$var")" || fail "store $var"
    echo "  $var -> sent only to $host"
  done < <(cred_specs)
  rm -f "$TMPD/req"

  find_machine
  if [ -z "$ID" ]; then
    step "Creating machine $NAME ($IMAGE, $CPUS vCPU, $MEMORY_MB MB, public port $PORT)"
    write_create_body
    api_json POST /v1/machines || fail "create machine"
    ID=$(jq -r '.id' <<<"$BODY")
  else
    step "Updating machine $NAME ($ID)"
    echo "  Keys added since it was created are not bound. To bind them: ./smol/cloud.sh destroy, then deploy."
  fi

  api GET "/v1/machines/$ID" || fail "get machine"
  if [ "$(jq -r '.state' <<<"$BODY")" != started ]; then
    echo "  starting..."
    api POST "/v1/machines/$ID/start" || [ "$CODE" = 409 ] || fail "start machine"
  fi
  wait_agent

  step "Uploading source"
  pack_source
  echo "  $(wc -l <"$TMPD/files" | tr -d ' ') files, $(du -h "$TMPD/src.tgz" | cut -f1)"
  upload "$TMPD/src.tgz" "$W/src.tgz" 0644
  write_app_env "$(machine_url)"
  upload "$TMPD/app.env" "$W/app.env" 0600

  step "Installing and building inside the machine (a few minutes the first time)"
  run_job "$BUILD"

  step "Restarting the server"
  run "$RESTART" >/dev/null || true
  wait_url

  # First deploy: the URL only exists once the port answers, so give the app its own URL now.
  if [ -z "${SMOL_APP_URL:-}" ] && ! grep -qF "APP_URL='$URL'" "$TMPD/app.env"; then
    write_app_env "$URL"
    upload "$TMPD/app.env" "$W/app.env" 0600
    run "$RESTART" >/dev/null || true
    wait_url
  fi

  step "Deployed"
  echo "  URL:      $URL"
  echo "  Log in:   ./smol/cloud.sh open   (or $URL/?token=<SMOL_APP_TOKEN from .env>, once)"
  echo "  Webhooks: $URL/api/photon/webhook  and  $URL/api/primitive/webhook"
}

cmd="${1:-deploy}"
shift || true
case "$cmd" in
  deploy) deploy ;;
  url) auth; require_machine; machine_url ;;
  open)
    auth; require_machine; app_token
    URL=$(machine_url); [ -n "$URL" ] || die "no URL: is the machine started? ./smol/cloud.sh start"
    link="$URL/?token=${APP_LOGIN_TOKEN:-}"
    if command -v open >/dev/null; then open "$link"; elif command -v xdg-open >/dev/null; then xdg-open "$link"
    else echo "$link"; fi ;;
  status)
    auth; require_machine
    api GET "/v1/machines/$ID" || fail "get machine"
    jq '{id, name, state, ready, url, ports, resources, lastActivityAt, error, hint}' <<<"$BODY" ;;
  logs) auth; require_machine; run "tail -n ${1:-100} $W/server.log" ;;
  exec) [ $# -gt 0 ] || die "usage: ./smol/cloud.sh exec <command>"; auth; require_machine; run "$*" ;;
  stop) auth; require_machine; api POST "/v1/machines/$ID/stop" || fail "stop"; echo "stopped $NAME" ;;
  start)
    auth; require_machine; api POST "/v1/machines/$ID/start" || fail "start"
    wait_url; echo "$URL" ;;
  destroy)
    auth; find_machine
    if [ -t 0 ] && [ "${1:-}" != -y ]; then
      read -r -p "Delete machine $NAME and its disk (releases, .data)? [y/N] " ans
      [ "$ans" = y ] || [ "$ans" = Y ] || exit 1
    fi
    if [ -n "$ID" ]; then api DELETE "/v1/machines/$ID" || fail "delete machine"; echo "deleted machine $NAME"; fi
    while read -r var _; do
      api DELETE "/v1/credentials/$(cred_name "$var")" && echo "deleted credential $(cred_name "$var")" || true
    done < <(cred_specs) ;;
  plan)
    need jq
    app_token
    echo "Machine: $NAME at $API"
    echo; echo "Credentials (value stays with smol; the machine sees a placeholder):"
    cred_specs | while read -r var host; do echo "  $(cred_name "$var"): \$$var -> $host"; done
    echo; echo "Create request:"
    write_create_body; jq . "$TMPD/req"
    echo; echo "App env ($W/app.env, secrets hidden):"
    [ -n "$APP_LOGIN_TOKEN" ] || echo "  (no APP_TOKEN or SMOL_APP_TOKEN yet: deploy generates one)"
    write_app_env "<public URL>" "<hidden>"; sed 's/^/  /' "$TMPD/app.env"
    echo; echo "Source upload:"
    pack_source; echo "  $(wc -l <"$TMPD/files" | tr -d ' ') files, $(du -h "$TMPD/src.tgz" | cut -f1) compressed" ;;
  -h|--help|help) awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0" ;;
  *) die "unknown command: $cmd (try ./smol/cloud.sh help)" ;;
esac
