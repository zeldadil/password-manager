#!/usr/bin/env bash
set -uo pipefail
R=/home/sap/.hermes/profiles/qa/cache/scratch/rv307/c1
cd "$R"
echo "HEAD $(git rev-parse HEAD)"
c() { sed -E 's/\x1b\[[0-9;]*m//g' | grep -E 'Test Files |Tests |error TS|×' | tr -s ' ' | head -10; }
echo "== crypto full"; (cd packages/crypto && npx vitest run 2>&1 | c)
echo "== crypto typecheck"; (cd packages/crypto && npx tsc --noEmit -p . 2>&1 | c; echo "rc=${PIPESTATUS[0]}")
echo "== api typecheck"; (cd apps/services/api && npx tsc --noEmit -p . 2>&1 | c; echo "rc=${PIPESTATUS[0]}")
echo "== api full"; (cd apps/services/api && npx vitest run 2>&1 | c)
echo "== gitleaks range (repo config)"; gitleaks detect --redact --log-opts="origin/master..pr307" > ../gl.txt 2>&1; echo "rc=$?"; tail -1 ../gl.txt
