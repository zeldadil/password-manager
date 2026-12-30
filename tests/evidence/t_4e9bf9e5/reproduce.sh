#!/usr/bin/env bash
# t_4e9bf9e5 — reproduce the M4 misattribution and its fix.
#
# A/B over the same inputs:
#   BEFORE = scripts/qa/e2e-engine-matrix.mjs at the branch point (origin/master 03dc6de)
#   AFTER  = scripts/qa/e2e-engine-matrix.mjs in the working tree
# Inputs:
#   1. the real Playwright report.json of CI run 52770570205 (artifact playwright-report),
#      with every web-webkit test removed (drop-project.mjs) → "web-webkit did not run";
#   2. the checker self-test (new C15 cases) run against BEFORE (expected RED) and AFTER.
#
# Usage (from the repo root, gh authenticated):  bash tests/evidence/t_4e9bf9e5/reproduce.sh [workdir]
set -uo pipefail

BASE=03dc6de
RUN=52770570205
REPO=zeldadil/password-manager
EVD=tests/evidence/t_4e9bf9e5
W="${1:-${TMPDIR:-/tmp}/t_4e9bf9e5-repro}"
mkdir -p "$W/before" "$W/after"

if [ ! -f "$W/run/test-results/report.json" ]; then
  gh run download "$RUN" -R "$REPO" -n playwright-report -D "$W/run" || exit 2
fi
REPORT="$W/run/test-results/report.json"
echo "report.json sha256: $(sha256sum "$REPORT" | cut -d' ' -f1)"
node "$EVD/drop-project.mjs" "$REPORT" "$W/no-web-webkit.json" web-webkit

git show "$BASE:scripts/qa/e2e-engine-matrix.mjs" > "$W/before/e2e-engine-matrix.mjs"
cp scripts/qa/e2e-engine-matrix.selftest.mjs "$W/before/"
cp scripts/qa/e2e-engine-matrix.mjs scripts/qa/e2e-engine-matrix.selftest.mjs "$W/after/"
echo "before checker sha256: $(sha256sum "$W/before/e2e-engine-matrix.mjs" | cut -d' ' -f1)"
echo "after  checker sha256: $(sha256sum "$W/after/e2e-engine-matrix.mjs" | cut -d' ' -f1)"

for side in before after; do
  echo
  echo "===== $side: real report, web-webkit removed (M2 detail lines elided, counted below)"
  node "$W/$side/e2e-engine-matrix.mjs" --report "$W/no-web-webkit.json" --json-out "$W/$side/matrix.json" --no-summary > "$W/$side/matrix.txt"
  echo "exit=$?"
  grep -v '^  M2_TEST_SET_DIVERGES' "$W/$side/matrix.txt"
  echo "M2 detail lines: $(grep -c '^  M2_TEST_SET_DIVERGES' "$W/$side/matrix.txt")"
  echo
  echo "===== $side: real report, unmodified"
  node "$W/$side/e2e-engine-matrix.mjs" --report "$REPORT" --json-out "$W/$side/full.json" --no-summary | tail -1
  echo
  echo "===== $side: self-test (with the C15 cases)"
  node "$W/$side/e2e-engine-matrix.selftest.mjs" > "$W/$side/selftest.txt"
  echo "exit=$?"
  grep -E '^FAIL|C15|passed,' "$W/$side/selftest.txt"
done
