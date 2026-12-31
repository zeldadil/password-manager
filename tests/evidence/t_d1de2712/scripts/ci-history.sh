#!/usr/bin/env bash
# Collect, for recent CI runs (all branches, latest attempt), the integration-job
# log lines of change-password.test.ts: the file duration and the lock-test
# line when vitest printed it (only when >300 ms or failed).
# Usage: ci-history.sh N OUTFILE LOGDIR
set -u
N="$1"; OUT="$2"; LOGS="$3"
mkdir -p "$LOGS"; : > "$OUT"
cd /home/sap/.hermes/kanban/workspaces/t_d1de2712/repo
for r in $(gh run list --workflow ci.yml -L "$N" --json databaseId --jq '.[].databaseId'); do
  job=$(gh api "repos/zeldadil/password-manager/actions/runs/$r/jobs" --jq '.jobs[] | select(.name=="integration") | .id' | head -1)
  [ -z "$job" ] && continue
  f="$LOGS/$job.log"
  [ -s "$f" ] || gh api "repos/zeldadil/password-manager/actions/jobs/$job/logs" > "$f" 2>/dev/null
  file=$(grep -aoE 'tests/auth/change-password\.test\.ts \([^)]*\) [0-9]+ms' "$f" | head -1)
  lock=$(grep -aE 'wrong change attempts lock the account' "$f" | grep -aoE '[0-9]+ms$' | head -1)
  echo "run=$r job=$job file=[$file] lock=[${lock:-not printed: <300ms}]" >> "$OUT"
done
wc -l < "$OUT"
