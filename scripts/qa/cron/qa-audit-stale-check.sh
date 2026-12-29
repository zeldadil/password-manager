#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────────────────────
# qa-audit-stale-check.sh — daily alarm for a weekly sign-off audit that did not
# run (t_cb30e3ef, QA_SIGN_OFF_GATE.md §6.5). Run by a Hermes cron job of the
# `qa` profile (`qa-audit-stale-check`, no_agent=true, deliver=local), daily.
#
# Installed copy: ~/.hermes/profiles/qa/scripts/qa-audit-stale-check.sh
#
# A job that did not run cannot report its own absence, so this is a SEPARATE
# job. It reads the newest `AUDIT-RUN:` stamp a `qa` comment left on the
# maintenance card (`signoff-audit-local.mjs check-stale`, default limit 8
# days). When it is missing or stale, it posts ONE comment per day on the
# maintenance card whose first line is `AUDIT MISSING <YYYY-MM-DD>` — read by
# the agents on the board, never sent to Telegram.
#
# It does NOT fetch: it reads signoff-audit-local.mjs from the weekly job's own
# clone (last fetched origin/master), so it keeps working while GitHub access
# is broken — exactly the outage it exists to catch. If that clone does not
# exist (the weekly job never succeeded), it falls back to a direct read of the
# board, so the alarm still fires.
#
# It never unblocks, completes, reassigns or edits a card. Exit: 0 = fresh,
# 1 = missing/stale (alarm posted or already posted today), 2 = could not check.
#
# Overrides (tests): QA_AUDIT_BOARD, QA_AUDIT_MAINTENANCE_CARD,
# QA_AUDIT_STATE_DIR, QA_AUDIT_HERMES_BIN, QA_AUDIT_REF, QA_AUDIT_MAX_AGE_DAYS,
# QA_AUDIT_NOW_ISO.
# ──────────────────────────────────────────────────────────────────────────────
set -uo pipefail

BOARD="${QA_AUDIT_BOARD:-$HOME/.hermes/kanban.db}"
MAINT="${QA_AUDIT_MAINTENANCE_CARD:-t_9c3f521a}"
STATE="${QA_AUDIT_STATE_DIR:-$HOME/.hermes/profiles/qa/cache/signoff-audit}"
HERMES_BIN="${QA_AUDIT_HERMES_BIN:-hermes}"
REF="${QA_AUDIT_REF:-origin/master}"
MAX_DAYS="${QA_AUDIT_MAX_AGE_DAYS:-8}"
NOW_ISO="${QA_AUDIT_NOW_ISO:-}"
CLONE="$STATE/clone"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/qa-audit-stale.XXXXXX")"
trap 'rm -rf -- "$TMP"' EXIT

now_args=()
[ -n "$NOW_ISO" ] && now_args=(--now-iso "$NOW_ISO")

line=""
code=2
if [ -d "$CLONE/.git" ] && git -C "$CLONE" show "$REF:scripts/qa/signoff-audit-local.mjs" > "$TMP/signoff-audit-local.mjs" 2>/dev/null; then
  line="$(node "$TMP/signoff-audit-local.mjs" check-stale --db "$BOARD" --maintenance-card "$MAINT" --max-age-days "$MAX_DAYS" "${now_args[@]}" 2>&1)"
  code=$?
else
  # Fallback without the clone: newest qa AUDIT-RUN stamp, straight from the board.
  last="$(sqlite3 -readonly "$BOARD" "SELECT substr(body, 12, 20) FROM task_comments WHERE task_id='$MAINT' AND author='qa' AND body LIKE 'AUDIT-RUN: %' ORDER BY created_at DESC, id DESC LIMIT 1" 2>/dev/null)" || last=""
  now_s="$(date -u ${NOW_ISO:+-d "$NOW_ISO"} +%s)"
  if [ -n "$last" ] && last_s="$(date -u -d "$last" +%s 2>/dev/null)" && [ $(( (now_s - last_s) / 86400 )) -lt "$MAX_DAYS" ]; then
    line="AUDIT OK: last AUDIT-RUN: $last (fallback read, no clone)"; code=0
  else
    line="AUDIT MISSING: no AUDIT-RUN: stamp on $MAINT newer than $MAX_DAYS days (last: ${last:-never}; fallback read, no clone at $CLONE)"; code=1
  fi
fi

echo "$line"
case "$code" in
  0) exit 0 ;;
  1) ;;
  *) echo "qa-audit-stale-check: check-stale could not run (exit $code)" >&2; exit 2 ;;
esac

day="$(date -u ${NOW_ISO:+-d "$NOW_ISO"} +%Y-%m-%d)"
first="AUDIT MISSING $day"
already="$(sqlite3 -readonly "$BOARD" "SELECT count(*) FROM task_comments WHERE task_id='$MAINT' AND author='qa' AND body LIKE '$first%'" 2>/dev/null || echo 0)"
if [ "${already:-0}" -gt 0 ]; then
  echo "qa-audit-stale-check: '$first' already posted on $MAINT today"
  exit 1
fi
body="$(printf '%s\n%s\nThe weekly sign-off audit (qa cron qa-weekly-signoff-audit) has not posted an AUDIT-RUN stamp within %s days. Check the job: hermes -p qa cron list. Look for an AUDIT-RUN-FAILED notice on this card for the cause.' "$first" "$line" "$MAX_DAYS")"
if HERMES_KANBAN_DB="$BOARD" "$HERMES_BIN" kanban comment --author qa "$MAINT" "$body" >/dev/null 2>&1; then
  echo "qa-audit-stale-check: '$first' posted on $MAINT"
else
  echo "qa-audit-stale-check: could not post '$first' on $MAINT" >&2
  exit 2
fi
exit 1
