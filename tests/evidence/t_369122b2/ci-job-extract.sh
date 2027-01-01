#!/usr/bin/env bash
# Extract the AR-4 scan lines from the lint-typecheck job logs of PR #284 (real) and #285 (negative control).
set -u
R=zeldadil/password-manager
OUT="$1"
S=/home/sap/.hermes/profiles/qa/cache/scratch
: > "$OUT"
for spec in "284 164675800095" "285 164675907191"; do
  set -- $spec
  gh api "repos/$R/actions/jobs/$2/logs" > "$S/t369-job-$2.log"
  echo "=== PR #$1 lint-typecheck job $2 — conclusion: $(gh api repos/$R/actions/jobs/$2 --jq .conclusion) — head $(gh api repos/$R/actions/jobs/$2 --jq .head_sha)" >> "$OUT"
  echo "full log sha256: $(sha256sum "$S/t369-job-$2.log" | cut -d' ' -f1)" >> "$OUT"
  grep -E "scan-test-data|scanned [0-9]+ file|RESULT:|FAIL  |line [0-9]+: real|cases passed|##\[error\]|Process completed" "$S/t369-job-$2.log" | sed -E 's/^[0-9T:.-]+Z //' >> "$OUT"
  echo >> "$OUT"
done
