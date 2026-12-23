#!/usr/bin/env bash
# Reflection's weekly job does two things, in this order:
#
# 1. When logged friction still lacks an outcome, it opens a background
#    Reflection chat (reached from the app, not the chat list) and hands it the
#    backlog. Every such run gets its own chat. The report handoff rechecks the
#    queue under a short lock, so overlapping runs cannot settle one entry twice.
# 2. Once that run has finished (or after INVESTIGATION_WAIT_SECS), so the card
#    includes what it found: when the proposals digest is due (digest.py: not
#    already sent in the last few days, and something to bring: undecided or approved-but-unfinished
#    proposals, or changed owner-chat notes), it posts the digest turn to the one
#    owner-visible proposals chat, creating that chat the first time or after
#    the owner deleted it. The digest asks its question there, so the owner
#    answers where the next week's card replaces this one.
#
# The chats are ordinary Möbius agent turns: the platform supervises them,
# picks the model from the owner's background agents, and records their cost.
set -euo pipefail

APP_ID="${1:?numeric app id required}"
HERE="$(cd "$(dirname "$0")" && pwd)"
STORAGE="${DATA_DIR:-/data}/apps/$APP_ID"
API="${API_BASE_URL:-http://localhost:8000}"
TODAY="$(date +%F)"
RUN="$(date -u +%Y%m%dT%H%M%S)"
# The proposals chat's app-chat scope; friction.js isProposalsChat matches it.
PROPOSALS_SCOPE="proposals"
# The job token lasts two hours, so the wait stays well inside it.
INVESTIGATION_WAIT_SECS="${INVESTIGATION_WAIT_SECS:-5400}"
POLL_SECS="${POLL_SECS:-60}"
IDLE_POLLS=10

# GET an API path with the app's token, printing the reply.
get() {
  curl -sf --max-time 30 -H @<(printf 'Authorization: Bearer %s\n' "$APP_TOKEN") "$API$1"
}

# POST stdin as JSON to an API path with the app's token, printing the reply.
post() {
  curl -sf --max-time 30 -X POST -H @<(printf 'Authorization: Bearer %s\n' "$APP_TOKEN") \
    -H "Content-Type: application/json" --data-binary @- "$API$1"
}

# A JSON body for a Reflection chat: the owner's chosen agent (without one the
# platform uses their background agents list) plus the given fields.
chat_body() {
  python3 - "$STORAGE/settings.json" "$@" <<'PY'
import json, sys
settings_path, *pairs = sys.argv[1:]
try:
  settings = json.load(open(settings_path, encoding="utf-8"))
except (OSError, ValueError):
  settings = {}
body = {key: settings[key] for key in ("provider", "model") if settings.get(key)}
for pair in pairs:
  key, value = pair.split("=", 1)
  body[key] = value == "true" if value in ("true", "false") else value
print(json.dumps(body))
PY
}

start_investigation() {
  local pending
  pending="$(python3 "$HERE/friction_queue.py" pending "$STORAGE" \
    | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')" || return 1
  [ "$pending" -gt 0 ] || return 0
  local reply chat_id
  reply="$(chat_body "scope=run-$RUN" "title=Reflection — $TODAY" \
    "content=Friction entries waiting for an outcome: $pending. Work through them following the \`reflection\` skill." \
    | post /api/app-chats/start)" || return 1
  chat_id="$(printf '%s' "$reply" \
    | python3 -c 'import json,sys; print(json.load(sys.stdin)["chat_id"])')" || return 1
  wait_for_chat "$chat_id"
}

# Returns once the run has published its report, or has stayed idle for several
# polls (it ended without one, or is stuck). A run can look idle briefly while
# queued or waiting for its helpers, and a chat list that cannot be read says
# nothing either way. The deadline keeps the week's card from being lost.
wait_for_chat() {
  local deadline=$((SECONDS + INVESTIGATION_WAIT_SECS)) idle=0 state
  while [ "$SECONDS" -lt "$deadline" ]; do
    sleep "$POLL_SECS"
    [ ! -s "$STORAGE/reports/$1.md" ] || return 0
    state="$(get /api/app-chats | python3 -c '
import json, sys
chats = json.load(sys.stdin)
print("running" if any(c.get("id") == sys.argv[1] and c.get("running") for c in chats) else "idle")
' "$1")" || continue
    if [ "$state" = idle ]; then idle=$((idle + 1)); else idle=0; fi
    [ "$idle" -lt "$IDLE_POLLS" ] || return 0
  done
}

start_weekly_digest() {
  local due content cid reply chat_id outcome
  # Close proposals nothing has repeated for four weeks, so the digest counts
  # and re-checks only live ones. A failure here never blocks the digest.
  python3 "$HERE/friction_queue.py" lapse "$STORAGE" "$(date -u +%F)" >/dev/null || true
  # Reflection's own chats (runs, the proposals chat, their helpers) are not
  # owner work. An app token can read only these; digest.py explains the rest.
  due="$(get /api/app-chats \
    | python3 "$HERE/digest.py" due "$STORAGE" "$TODAY" --app-chats /dev/stdin)" || return 1
  content="$(python3 - "$due" <<'PY'
import json, sys
due = json.loads(sys.argv[1])
if due["due"]:
  print(f"Weekly proposals digest. Proposals waiting for your decision: {due['undecided']}; "
        f"approved but not yet implemented: {due['approved_unfinished']}; "
        f"chat notes changed since the last review: {due['notes_waiting']}. Re-read the "
        "`reflection` skill file now, since it may have changed since earlier weeks, and follow "
        "section 5. Do the repeated-work review (5.3) of the changed chat notes before building "
        "the card, and build the visual guide page (5.4) when the card has two or more options. "
        "Take the time the review needs.")
PY
)" || return 1
  [ -n "$content" ] || return 0
  # One digest per day at most: the cid makes a retried post a duplicate.
  cid="reflection-digest-$TODAY"
  reply="$(chat_body "scope=$PROPOSALS_SCOPE" "title=Reflection proposals" \
    "owner_visible=true" "content=$content" "cid=$cid" | post /api/app-chats/start)" || return 1
  read -r chat_id outcome < <(printf '%s' "$reply" \
    | python3 -c 'import json,sys; r=json.load(sys.stdin); print(r["chat_id"], r["outcome"])') || return 1
  if [ "$outcome" = "reused" ]; then
    # The chat exists and already had its first turn: this week is a new turn
    # in it. While a turn runs there, the platform queues this one behind it.
    python3 -c 'import json,sys; print(json.dumps({"content": sys.argv[1], "cid": sys.argv[2]}))' \
      "$content" "$cid" | post "/api/chats/$chat_id/messages" >/dev/null || return 1
  fi
  python3 "$HERE/digest.py" started "$STORAGE" "$TODAY" >/dev/null
}

# A failure in one must not cost the other its run; either failure still fails
# the job, and the digest is retried on the next run.
status=0
start_investigation || status=1
start_weekly_digest || status=1
exit "$status"
