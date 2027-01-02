#!/usr/bin/env bash
# qa: run the literal probes against the PR #315 helper (merged onto master), in a throwaway copy of the probe spec.
set -euo pipefail
R=/home/sap/.hermes/profiles/qa/cache/scratch/rv315
Q=/home/sap/.hermes/profiles/qa/cache/scratch/rv315-qa
OUT=$Q/probe-output.txt
: > "$OUT"
cp "$Q/qa-probe.test.ts" "$R/packages/crypto/tests/qa-probe.test.ts"
cd "$R/packages/crypto"
set +e
QA_PROBE_OUT="$OUT" npx vitest run tests/qa-probe.test.ts > "$Q/probe-vitest.txt" 2>&1
rc=$?
set -e
rm -f "$R/packages/crypto/tests/qa-probe.test.ts"
echo "vitest rc=$rc"
tail -4 "$Q/probe-vitest.txt"
cd "$R" && echo "status: [$(git status --porcelain)]"
cat "$OUT"
