#!/usr/bin/env bash
# t_dbecf24d r3 finding: does the completion hook let a card whose newest qa verdict is `fail` complete?
# Fires the REAL installed qa hook against a .backup snapshot (live board not written), card t_dbecf24d,
# whose newest qa comment (1084) is `QA-VERDICT: fail`.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${HERE}/../../.." && pwd)"
SCR="${TMPDIR:-/home/sap/.hermes/profiles/qa/cache/scratch}/t_dbecf24d-r3-r3probe"
mkdir -p "${SCR}"
SNAP="${SCR}/board.db"; rm -f "${SNAP}"
sqlite3 /home/sap/.hermes/kanban.db ".backup '${SNAP}'"
echo "newest qa verdict comment on t_dbecf24d: $(sqlite3 "${SNAP}" "SELECT id||' '||substr(body,1,18) FROM task_comments WHERE task_id='t_dbecf24d' AND author='qa' ORDER BY created_at DESC, id DESC LIMIT 1")"
echo "status: $(sqlite3 "${SNAP}" "SELECT status FROM tasks WHERE id='t_dbecf24d'")"
printf '{"args":{"task_id":"t_dbecf24d","summary":"r3 probe"},"task_id":"t_dbecf24d"}\n' > "${SCR}/payload.json"
cd "${REPO}" || exit 1
env -u HERMES_KANBAN_TASK -u HERMES_KANBAN_WORKSPACE -u HERMES_KANBAN_BRANCH \
  HERMES_HOME=/home/sap/.hermes/profiles/qa HERMES_KANBAN_DB="${SNAP}" \
  hermes hooks test pre_tool_call --for-tool kanban_complete --payload-file "${SCR}/payload.json" 2>&1
echo "hooks-test exit=$?"
echo "--- same card, status forced to done in the snapshot, audit view:"
sqlite3 "${SNAP}" "UPDATE tasks SET status='done', completed_at=strftime('%s','now') WHERE id='t_dbecf24d'"
env -u HERMES_KANBAN_TASK node scripts/qa/signoff-gate.mjs check --task t_dbecf24d --db "${SNAP}" --repo "${REPO}" 2>&1 | grep -E 'FAIL|ok  |R3_' | cut -c1-160
