#!/usr/bin/env bash
set -uo pipefail
cd /home/sap/.hermes/profiles/qa/cache/scratch/rv296/c1
echo "node: $(node --version)"
echo "HEAD: $(git rev-parse HEAD) (merge of pr296 ed7c91a onto origin/master $(git rev-parse origin/master))"
pnpm install --frozen-lockfile > ../install.txt 2>&1; echo "install rc=$?"
cat packages/crypto/package.json | grep -A12 '"scripts"'
echo "== typecheck crypto"; (cd packages/crypto && pnpm run typecheck 2>&1 | tail -3); echo "rc=${PIPESTATUS[0]}"
echo "== typecheck api"; (cd apps/services/api && pnpm run typecheck 2>&1 | tail -3)
echo "== typecheck web"; (cd apps/web && pnpm run typecheck 2>&1 | tail -3)
echo "== crypto unit"; (cd packages/crypto && npx vitest run 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g' | grep -E "Test Files|Tests |FAIL|server-barrel|conformance|✓|×" | tail -25)
echo "== api auth subset"; (cd apps/services/api && npx vitest run tests/auth/unlock-security.test.ts tests/auth/change-password-security.test.ts tests/auth/kdf-validation.unit.test.ts 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g' | grep -E "Test Files|Tests |FAIL|×" | tail -10)
echo "== api full"; (cd apps/services/api && npx vitest run 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g' | grep -E "Test Files|Tests |FAIL|×" | tail -15)
echo "== lint"; pnpm -w run lint > ../lint.txt 2>&1; echo "lint rc=$?"; tail -5 ../lint.txt
