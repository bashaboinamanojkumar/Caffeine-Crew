#!/usr/bin/env bash
# slack.sh: small Slack Web API CLI for the #all-caffeinecrew coordinator.
#
#   slack.sh whoami                   bot identity and workspace
#   slack.sh channel                  id of the watched channel (the bot joins it if needed)
#   slack.sh thread <thread_ts>       print a thread as "[ts] name: text" lines
#   slack.sh post <thread_ts> <text>  reply in a thread ("-" reads the text from stdin)
#   slack.sh say <text>               top-level post in the channel ("-" reads stdin); starts no agent
#   slack.sh watch                    wait for new threads or replies, print them as JSON lines, exit
#   slack.sh track <thread_ts>        watch a thread's replies
#   slack.sh untrack <thread_ts>      stop watching a thread
#
# Token: $SLACK_BOT_TOKEN, else the SLACK_BOT_TOKEN= line of the repo's .env.
# State (watched threads, name cache): .data/slack-monitor/ (gitignored).
set -euo pipefail

ROOT=/Users/waken/workspace/hackthon
STATE_DIR=${SLACK_STATE_DIR:-$ROOT/.data/slack-monitor}
CHANNEL_NAME=${SLACK_CHANNEL_NAME:-all-caffeinecrew}
INTERVAL=${SLACK_POLL_INTERVAL:-3}
STATE=$STATE_DIR/state.json
USERS=$STATE_DIR/users.json
mkdir -p "$STATE_DIR"

die() { echo "slack.sh: $*" >&2; exit 1; }

load_token() {
  [ -n "${SLACK_BOT_TOKEN:-}" ] && return 0
  if [ -f "$ROOT/.env" ]; then
    SLACK_BOT_TOKEN=$(sed -n 's/^SLACK_BOT_TOKEN=//p' "$ROOT/.env" | tail -n 1 | tr -d "\"' \r")
  fi
  [ -n "${SLACK_BOT_TOKEN:-}" ] || die "SLACK_BOT_TOKEN is missing: add SLACK_BOT_TOKEN=xoxb-... to $ROOT/.env"
}

# api METHOD [key=value ...]: form POST; prints the JSON, fails when ok is false.
api() {
  load_token
  local method=$1; shift
  local args=() kv resp err try
  for kv in "$@"; do args+=(--data-urlencode "$kv"); done
  for try in 1 2 3 4; do
    resp=$(curl -sS --max-time 30 -X POST "https://slack.com/api/$method" \
      -H "Authorization: Bearer $SLACK_BOT_TOKEN" ${args[@]+"${args[@]}"}) || { sleep 5; continue; }
    err=$(jq -r 'if .ok then "" else (.error // "unknown") end' <<<"$resp" 2>/dev/null) || err=bad_json
    case $err in
      "") printf '%s\n' "$resp"; return 0 ;;
      ratelimited|bad_json) sleep $((try * 15)) ;;
      *) echo "slack.sh: $method failed: $err" >&2; return 1 ;;
    esac
  done
  echo "slack.sh: $method failed after retries" >&2
  return 1
}

channel_id() {
  local f=$STATE_DIR/channel_id id="" cursor="" page
  if [ -s "$f" ]; then cat "$f"; return 0; fi
  while [ -z "$id" ]; do
    page=$(api conversations.list types=public_channel exclude_archived=true limit=1000 ${cursor:+cursor=$cursor})
    id=$(jq -r --arg n "$CHANNEL_NAME" '.channels[] | select(.name == $n) | .id' <<<"$page" | head -n 1)
    [ -n "$id" ] && break
    cursor=$(jq -r '.response_metadata.next_cursor // ""' <<<"$page")
    [ -n "$cursor" ] || die "channel #$CHANNEL_NAME not found"
  done
  api conversations.join channel="$id" >/dev/null || die "could not join #$CHANNEL_NAME: invite the bot there"
  printf '%s\n' "$id" > "$f"
  echo "$id"
}

name() {
  local uid=$1 n=""
  [ -f "$USERS" ] || echo '{}' > "$USERS"
  n=$(jq -r --arg u "$uid" '.[$u] // empty' "$USERS")
  if [ -z "$n" ]; then
    n=$(api users.info user="$uid" 2>/dev/null |
      jq -r '.user | ((.profile.display_name // "") | select(. != "")) // .real_name // .name // empty') || n=""
    [ -n "$n" ] || n=$uid
    jq --arg u "$uid" --arg n "$n" '.[$u] = $n' "$USERS" > "$USERS.tmp" && mv "$USERS.tmp" "$USERS"
  fi
  printf '%s' "$n"
}

# Slack text -> readable text: <@U123> -> @name, then undo Slack's &lt; &gt; &amp; escaping.
plain() {
  local text=$1 id n
  for id in $(grep -oE '<@[UW][A-Z0-9]+>' <<<"$text" | tr -d '<@>' | sort -u || true); do
    n=$(name "$id")
    text=${text//"<@$id>"/"@$n"}
  done
  text=${text//"&lt;"/"<"}
  text=${text//"&gt;"/">"}
  text=${text//"&amp;"/"&"}
  printf '%s' "$text"
}

thread() {
  local ts=$1 ch resp m
  ch=$(channel_id)
  resp=$(api conversations.replies channel="$ch" ts="$ts" limit=1000)
  while IFS= read -r m; do
    [ -n "$m" ] || continue
    printf '[%s] %s: %s%s\n' "$(jq -r .ts <<<"$m")" "$(name "$(jq -r '.user // .bot_id // "?"' <<<"$m")")" \
      "$(plain "$(jq -r '.text // ""' <<<"$m")")" \
      "$(jq -r '[.files[]?.name] | if length > 0 then " [files: " + join(", ") + "]" else "" end' <<<"$m")"
  done < <(jq -c '.messages[]' <<<"$resp")
}

post() {
  local ts=$1 text=$2
  [ "$text" = "-" ] && text=$(cat)
  [ -n "$text" ] || die "empty message"
  api chat.postMessage channel="$(channel_id)" thread_ts="$ts" text="$text" \
    unfurl_links=false unfurl_media=false | jq -r .ts
}

init_state() {
  local bot
  bot=$(api auth.test | jq -r .user_id)
  jq -n --arg s "$(date +%s).000000" --arg b "$bot" '{since: $s, bot_user: $b, threads: {}}' > "$STATE"
}

save_state() { printf '%s\n' "$1" > "$STATE.tmp" && mv "$STATE.tmp" "$STATE"; }

# People's posts only: not the bot's own, not join/leave/topic housekeeping.
JQ_KEEP='def keep($bot): select((.user // "") != $bot and (.subtype == null or .subtype == "file_share" or .subtype == "thread_broadcast"));'

event() { # type message_json thread_ts
  local m=$2
  jq -cn --arg type "$1" --arg tts "$3" --arg who "$(name "$(jq -r '.user // "?"' <<<"$m")")" \
    --arg text "$(plain "$(jq -r '.text // ""' <<<"$m")")" --argjson m "$m" \
    '{type: $type, thread_ts: $tts, ts: $m.ts, user: $who, text: $text, files: [$m.files[]?.name]}'
}

# One conversations.history call per poll. Thread parents in it carry latest_reply, so
# conversations.replies is only called for threads that actually changed. Threads whose
# parent has scrolled out of the last 200 top-level posts are rechecked every FALLBACK polls.
FALLBACK=${SLACK_FALLBACK_POLLS:-20}

watch() {
  local ch state bot since resp lmap m ts last latest newest out tick=0
  ch=$(channel_id)
  [ -s "$STATE" ] || init_state
  while :; do
    tick=$((tick + 1))
    state=$(cat "$STATE")
    bot=$(jq -r .bot_user <<<"$state")
    since=$(jq -r .since <<<"$state")
    out=""

    if ! resp=$(api conversations.history channel="$ch" limit=200); then
      # Bad token, missing scope or Slack down: wake the coordinator instead of spinning silently.
      echo '{"type":"error","text":"conversations.history failed; see stderr"}'
      return 1
    fi

    # New top-level posts: each one starts a feature thread.
    while IFS= read -r m; do
      [ -n "$m" ] || continue
      ts=$(jq -r .ts <<<"$m")
      state=$(jq --arg t "$ts" '.threads[$t] = $t' <<<"$state")
      out+=$(event new_thread "$m" "$ts")$'\n'
    done < <(jq -c --arg bot "$bot" --arg s "$since" --argjson seen "$(jq -c .threads <<<"$state")" "$JQ_KEEP"'
      [.messages[] | select(.ts > $s and (.thread_ts == null or .thread_ts == .ts) and (.ts as $t | $seen | has($t) | not))
       | keep($bot)]
      | sort_by(.ts) | .[]' <<<"$resp")
    newest=$(jq -r --arg s "$since" '[.messages[].ts, $s] | max' <<<"$resp")
    state=$(jq --arg s "$newest" '.since = $s' <<<"$state")
    lmap=$(jq -c '[.messages[] | {key: .ts, value: (.latest_reply // .ts)}] | from_entries' <<<"$resp")

    # Watched threads with replies newer than what we've seen.
    while IFS=$'\t' read -r ts last latest; do
      [ -n "$ts" ] || continue
      if [ "$latest" = "?" ]; then
        [ $((tick % FALLBACK)) -eq 1 ] || continue
      elif [[ ! "$latest" > "$last" ]]; then
        continue
      fi
      resp=$(api conversations.replies channel="$ch" ts="$ts" oldest="$last" limit=200) || continue
      while IFS= read -r m; do
        [ -n "$m" ] || continue
        out+=$(event reply "$m" "$ts")$'\n'
      done < <(jq -c --arg bot "$bot" --arg l "$last" "$JQ_KEEP"'
        [.messages[] | select(.ts > $l) | keep($bot)] | sort_by(.ts) | .[]' <<<"$resp")
      newest=$(jq -r --arg l "$last" '[.messages[].ts, $l] | max' <<<"$resp")
      state=$(jq --arg t "$ts" --arg l "$newest" '.threads[$t] = $l' <<<"$state")
    done < <(jq -r --argjson lm "$lmap" '
      .threads | to_entries[] | [.key, .value, ($lm[.key] // "?")] | @tsv' <<<"$state")

    save_state "$state"
    if [ -n "$out" ]; then printf '%s' "$out"; return 0; fi
    sleep "$INTERVAL"
  done
}

# Dispatch lives in a function called on one line with exit, so bash has parsed it all
# before running: editing this file while `watch` runs can't break the running copy.
main() {
  local cmd=${1:-}
  [ $# -gt 0 ] && shift
  case $cmd in
    whoami) api auth.test | jq '{team, url, user, user_id, bot_id}' ;;
    channel) channel_id ;;
    thread) [ $# -ge 1 ] || die "usage: thread <thread_ts>"; thread "$1" ;;
    post) [ $# -ge 2 ] || die "usage: post <thread_ts> <text|->"; post "$1" "$2" ;;
    say) [ $# -ge 1 ] || die "usage: say <text|->"; t=$1; [ "$t" = "-" ] && t=$(cat)
      api chat.postMessage channel="$(channel_id)" text="$t" unfurl_links=false unfurl_media=false | jq -r .ts ;;
    watch) watch ;;
    track) [ $# -ge 1 ] || die "usage: track <thread_ts>"; [ -s "$STATE" ] || init_state
      save_state "$(jq --arg t "$1" '.threads[$t] //= $t' "$STATE")" ;;
    untrack) [ $# -ge 1 ] || die "usage: untrack <thread_ts>"
      save_state "$(jq --arg t "$1" 'del(.threads[$t])' "$STATE")" ;;
    *) sed -n '2,14p' "$0"; exit 1 ;;
  esac
}

main "$@"; exit $?
