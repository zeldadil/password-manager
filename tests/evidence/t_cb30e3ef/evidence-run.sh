#!/usr/bin/env bash
# t_cb30e3ef — evidence run. Every board write goes to a .backup SNAPSHOT of the live
# board (QA_AUDIT_BOARD / HERMES_KANBAN_DB), except check C1, which only READS the live board.
#   A1  invalid credential, no clone yet  → clone fails  → AUDIT-RUN-FAILED on the snapshot card
#   A2  invalid credential, existing clone → fetch fails → AUDIT-RUN-FAILED (the 7-week production case)
#   B   success path (GitHub off for the gate, so it is quick) → AUDIT-RUN, and no AUDIT-RUN-FAILED
#   C1  check-stale, real, on the live board (read only)       → AUDIT OK, nothing posted
#   C2  check-stale on the snapshot, clock +10 days             → AUDIT MISSING posted; same day again → not reposted
#   C3  check-stale with no clone at all (fallback read)        → AUDIT MISSING posted
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "${HERE}/../../.." && pwd)"
W="${REPO}/scripts/qa/cron/qa-weekly-signoff-audit.sh"
C="${REPO}/scripts/qa/cron/qa-audit-stale-check.sh"
SCR="${TMPDIR:-/home/sap/.hermes/profiles/qa/cache/scratch}/t_cb30e3ef-ev.$(date -u +%H%M%S)"
mkdir -p "${SCR}"
SNAP="${SCR}/board.db"
sqlite3 /home/sap/.hermes/kanban.db ".backup '${SNAP}'"
MAINT=t_9c3f521a
# The repo is public again, so GitHub serves it even with a bad credential. To reproduce the
# production failure byte for byte ("remote: Invalid username or token ... Authentication failed",
# what the cron logged for 7 weeks while the repo was private), the fake credential is sent to a
# repository that does not exist: GitHub then answers exactly as it did for the private repo.
# Assembled at run time so that no credential-shaped literal sits in the file (a gitleaks
# generic-api-key false positive on the first version, baselined in docs/security/gitleaks-baseline.md G7).
FAKE_USER="x-access-token"; FAKE_PASS="not-a-real-$(printf %s credential)"
FAKE="https://${FAKE_USER}:${FAKE_PASS}@github.com/zeldadil/qa-no-such-repo.git"
last_qa() { sqlite3 "${SNAP}" "SELECT id||' | '||replace(body,char(10),' / ') FROM task_comments WHERE task_id='${MAINT}' AND author='qa' ORDER BY id DESC LIMIT 1" | cut -c1-400; }
count() { sqlite3 "${SNAP}" "SELECT count(*) FROM task_comments WHERE task_id='${MAINT}' AND author='qa' AND body LIKE '$1%'"; }
# The failure must come from the credential, not from the host's gh helper or a prompt.
export GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0
echo "# $(date -u +%FT%TZ) · branch HEAD $(git -C "${REPO}" rev-parse HEAD) · snapshot ${SNAP}"
echo "# wrapper sha256 $(sha256sum < "$W" | cut -c1-64) · stale-check sha256 $(sha256sum < "$C" | cut -c1-64)"
echo "# before: AUDIT-RUN-FAILED on ${MAINT} in snapshot = $(count 'AUDIT-RUN-FAILED:') · AUDIT MISSING = $(count 'AUDIT MISSING')"
echo
echo "=== A1: invalid credential, no clone yet ==="
QA_AUDIT_BOARD="${SNAP}" QA_AUDIT_STATE_DIR="${SCR}/stateA1" QA_AUDIT_REPO_URL="${FAKE}" bash "$W"; echo "wrapper exit=$?"
echo "newest qa comment: $(last_qa)"
echo "credential leaked into the notice: $(sqlite3 "${SNAP}" "SELECT count(*) FROM task_comments WHERE body LIKE '%not-a-real-credential%'")"
echo
echo "=== A2: invalid credential, existing clone (fetch fails) ==="
mkdir -p "${SCR}/stateA2"
git clone --quiet --no-checkout /home/sap/password-manager "${SCR}/stateA2/clone"
git -C "${SCR}/stateA2/clone" remote set-url origin "${FAKE}"
QA_AUDIT_BOARD="${SNAP}" QA_AUDIT_STATE_DIR="${SCR}/stateA2" bash "$W"; echo "wrapper exit=$?"
echo "newest qa comment: $(last_qa)"
echo "credential leaked into the notice: $(sqlite3 "${SNAP}" "SELECT count(*) FROM task_comments WHERE body LIKE '%not-a-real-credential%'")"
echo "AUDIT-RUN-FAILED count now: $(count 'AUDIT-RUN-FAILED:') (expected before+2)"
echo
echo "=== B: success path (gate with QA_GATE_GITHUB=off), real clone URL ==="
unset GIT_CONFIG_GLOBAL
F_BEFORE="$(count 'AUDIT-RUN-FAILED:')"; R_BEFORE="$(count 'AUDIT-RUN: ')"
QA_GATE_GITHUB=off QA_AUDIT_BOARD="${SNAP}" QA_AUDIT_STATE_DIR="${SCR}/stateB" bash "$W" 2>&1 | tail -2; echo "wrapper exit=${PIPESTATUS[0]}"
echo "AUDIT-RUN: ${R_BEFORE} → $(count 'AUDIT-RUN: ') · AUDIT-RUN-FAILED: ${F_BEFORE} → $(count 'AUDIT-RUN-FAILED:') (expected +1 / +0)"
echo "newest qa comment: $(last_qa | cut -c1-200)"
echo
echo "=== C1: check-stale, real, live board (read only) ==="
LIVE_BEFORE="$(sqlite3 /home/sap/.hermes/kanban.db "SELECT count(*) FROM task_comments WHERE task_id='${MAINT}'")"
QA_AUDIT_HERMES_BIN=/bin/false bash "$C"; echo "stale-check exit=$?"
echo "live comments on ${MAINT}: ${LIVE_BEFORE} → $(sqlite3 /home/sap/.hermes/kanban.db "SELECT count(*) FROM task_comments WHERE task_id='${MAINT}'") (no write; HERMES bin is /bin/false anyway)"
echo
NOW10="$(date -u -d '+10 days' +%Y-%m-%dT%H:%M:%SZ)"
echo "=== C2: check-stale on the snapshot, clock = ${NOW10} ==="
QA_AUDIT_BOARD="${SNAP}" QA_AUDIT_NOW_ISO="${NOW10}" bash "$C"; echo "stale-check exit=$?"
echo "newest qa comment: $(last_qa)"
echo "--- same day again:"
QA_AUDIT_BOARD="${SNAP}" QA_AUDIT_NOW_ISO="${NOW10}" bash "$C"; echo "stale-check exit=$?"
echo "AUDIT MISSING count: $(count 'AUDIT MISSING') (expected 1)"
echo
NOW11="$(date -u -d '+11 days' +%Y-%m-%dT%H:%M:%SZ)"
echo "=== C3: check-stale with no clone (fallback read), clock = ${NOW11} ==="
QA_AUDIT_BOARD="${SNAP}" QA_AUDIT_STATE_DIR="${SCR}/empty" QA_AUDIT_NOW_ISO="${NOW11}" bash "$C"; echo "stale-check exit=$?"
echo "newest qa comment: $(last_qa)"
echo
echo "=== live board untouched by A/B/C2/C3 ==="
echo "live AUDIT-RUN-FAILED / AUDIT MISSING on ${MAINT}: $(sqlite3 /home/sap/.hermes/kanban.db "SELECT count(*) FROM task_comments WHERE task_id='${MAINT}' AND (body LIKE 'AUDIT-RUN-FAILED:%' OR body LIKE 'AUDIT MISSING%')")"
