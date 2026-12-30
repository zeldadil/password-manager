#!/usr/bin/env bash
# QA-002d (t_0c22d797): condense a CI e2e job log into the evidence summary
# (failing tests, rule/node counts, per-engine verdict, A11Y lines).
# Usage: bash summarize-ci-log.sh <job-log> <label>
set -uo pipefail
log="${1:?job log}"
label="${2:?label}"
strip() { sed 's/^[0-9T:.-]*Z //' | LC_ALL=C tr -cd '\11\12\40-\176'; }
echo "# $label"
echo "source log sha256: $(sha256sum "$log" | cut -d' ' -f1)  bytes: $(wc -c < "$log")"
echo
echo "## failing tests"
grep -E '^\S+ +[0-9]+\) \[' "$log" | strip | sort -u
echo
echo "## per-engine verdict (scripts/qa/e2e-engine-matrix.mjs)"
grep -E '(PASS|FAIL) (chromium|firefox|webkit|web-chromium|web-firefox|web-webkit):|engine matrix:' "$log" | strip
echo
echo "## a11y findings (rule: target, count over all engines/states)"
grep -oE '\[(serious|critical|moderate|minor)\] [a-z0-9-]+: [^ ]+( > [^ ]+)?' "$log" | strip | sort | uniq -c | sort -rn
echo
echo "## a11y states failing, per engine"
grep -E 'Error: axe violations on' "$log" | strip | awk '{print $NF}' | sort | uniq -c
echo
echo "## pinned-violation and mutation assertions"
grep -oE 'known violation [^:]+ no longer reported on [^:]+|mutation "[^"]+" did not fail [a-z-]+ on [^\n]+' "$log" | strip | sort | uniq -c
echo
echo "## visual: snapshots that differ (name, differing pixels)"
grep -E 'Snapshot: |^\S+ +[0-9]+ pixels \(' "$log" | strip | sed 's/^ *//' | paste - - | sort | uniq -c
echo
echo "## A11Y lines"
grep -E 'A11Y web-' "$log" | strip
