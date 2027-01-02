#!/usr/bin/env bash
# qa: full suites + typecheck/lint on (origin/master 20eb2bd + PR #315 head 1641f69, conflict resolved locally by qa)
set -uo pipefail
R=/home/sap/.hermes/profiles/qa/cache/scratch/rv315
Q=/home/sap/.hermes/profiles/qa/cache/scratch/rv315-qa
cd "$R"
echo "HEAD $(git rev-parse HEAD) parents $(git log -1 --format=%P)"
echo "node $(node --version)"
cd "$R/apps/services/api" && npx vitest run > "$Q/api-unit.txt" 2>&1; echo "api unit rc=$?"; grep -E "^\s+(Test Files|Tests)\s" "$Q/api-unit.txt" | sed -E 's/\x1b\[[0-9;]*m//g'
cd "$R/packages/crypto" && npx vitest run > "$Q/crypto-unit.txt" 2>&1; echo "crypto unit rc=$?"; grep -E "^\s+(Test Files|Tests)\s" "$Q/crypto-unit.txt" | sed -E 's/\x1b\[[0-9;]*m//g'
cd "$R" && pnpm -r run typecheck > "$Q/typecheck.txt" 2>&1; echo "typecheck rc=$?"
cd "$R" && pnpm run lint > "$Q/lint.txt" 2>&1; echo "lint rc=$?"; tail -3 "$Q/lint.txt"
