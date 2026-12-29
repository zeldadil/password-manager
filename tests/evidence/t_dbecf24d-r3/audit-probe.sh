#!/usr/bin/env bash
# t_dbecf24d round 3 — criterion 3: does the scheduled audit count and list A11, and is an A11 in
# production visible? Read-only: every audit below runs with --dry-run (no board write) against a
# sqlite3 .backup SNAPSHOT of the live board, from this checkout (scripts == origin/master).
#   1. check-stale on the LIVE board (read-only): when was the last AUDIT-RUN stamp?
#   2. the cron job's own execution history (qa profile, 730e2daf32cc): which weekly runs failed, why.
#   3. dry-run audit, GitHub live   (--fail-on-a11): A11 count/list, exit code.
#   4. dry-run audit, GitHub off    (QA_GATE_GITHUB=off, --fail-on-a11): the A11 path, exit code.
#   5. dry-run audit, GitHub unreachable by credential (GH_TOKEN=x (invalid), GH_CONFIG_DIR=<empty>):
#      what the gate reports when the token is bad (the 2026-11/12 production failure mode).
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${HERE}/../../.." && pwd)"
OUT="${HERE}/audit"
SCR="${TMPDIR:-/home/sap/.hermes/profiles/qa/cache/scratch}/t_dbecf24d-r3-audit"
mkdir -p "${OUT}" "${SCR}/reports-live" "${SCR}/reports-off" "${SCR}/reports-badcred" "${SCR}/ghcfg-empty"
cd "${REPO}" || exit 1
for f in scripts/qa/signoff-gate.mjs scripts/qa/signoff-audit-local.mjs scripts/qa/cron/qa-weekly-signoff-audit.sh; do
  a=$(git show "origin/master:${f}" | sha256sum | cut -c1-64); b=$(sha256sum < "${f}" | cut -c1-64)
  echo "${f} checkout=${b} origin/master=${a} $([ "$a" = "$b" ] && echo same || echo DIFFERENT)"
done > "${OUT}/revision.txt"
echo "origin/master $(git rev-parse origin/master)" >> "${OUT}/revision.txt"
echo "installed cron script sha256 $(sha256sum < /home/sap/.hermes/profiles/qa/scripts/qa-weekly-signoff-audit.sh | cut -c1-64)" >> "${OUT}/revision.txt"

# 1. check-stale (live board, read-only)
node scripts/qa/signoff-audit-local.mjs check-stale --db /home/sap/.hermes/kanban.db --maintenance-card t_9c3f521a > "${OUT}/check-stale.txt" 2>&1
echo "exit=$?" >> "${OUT}/check-stale.txt"

# 2. cron execution history
EX=/home/sap/.hermes/profiles/qa/cron/executions.db
sqlite3 -header "${EX}" "SELECT claimed_at,status FROM executions WHERE job_id='730e2daf32cc' ORDER BY claimed_at" > "${OUT}/cron-executions.txt" 2>&1
echo "--- incidents (acked_at/alerted_at empty = never acknowledged / never alerted)" >> "${OUT}/cron-executions.txt"
sqlite3 -header "${EX}" "SELECT state,failure_type,first_seen_at,last_seen_at,acked_at,alerted_at,replace(error,char(10),' / ') AS error FROM cron_incidents WHERE job_id='730e2daf32cc'" >> "${OUT}/cron-executions.txt" 2>&1
hermes -p qa cron list > "${OUT}/cron-list.txt" 2>&1

# snapshot
SNAP="${SCR}/board-snapshot.db"; rm -f "${SNAP}"
sqlite3 /home/sap/.hermes/kanban.db ".backup '${SNAP}'"

run() { # label, env...
  local label="$1"; shift
  env -u HERMES_KANBAN_TASK -u HERMES_KANBAN_WORKSPACE -u HERMES_KANBAN_BRANCH "$@" QA_GATE_GH_BUDGET_MS=600000 \
    node scripts/qa/signoff-audit-local.mjs run --db "${SNAP}" --repo "${REPO}" --maintenance-card t_9c3f521a \
    --out-dir "${SCR}/reports-${label}" --revision-label origin/master --fail-on-a11 --dry-run \
    > "${OUT}/dryrun-${label}.out.txt" 2>&1
  echo "exit=$?" >> "${OUT}/dryrun-${label}.out.txt"
  local txt; txt=$(ls -t "${SCR}/reports-${label}"/qa-signoff-audit-*.txt | head -1)
  cp "${txt}" "${OUT}/report-${label}.txt"
  cp "${txt%.txt}.json" "${OUT}/report-${label}.json"
}
run live
run off QA_GATE_GITHUB=off
run badcred GH_TOKEN=x GH_CONFIG_DIR="${SCR}/ghcfg-empty"
sed -i "s#${SCR}#<scratch>#g" "${OUT}"/*.txt
# the live board must not carry any dry-run write
echo "AUDIT comments on t_9c3f521a after this run start: $(sqlite3 /home/sap/.hermes/kanban.db "SELECT count(*) FROM task_comments WHERE task_id='t_9c3f521a' AND created_at > $(date -d '-30 min' +%s)")" >> "${OUT}/revision.txt"
