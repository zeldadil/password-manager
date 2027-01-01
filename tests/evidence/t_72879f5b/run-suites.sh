#!/usr/bin/env bash
# Replay the security-relevant suites on master for t_72879f5b.
set -u
cd "$(dirname "$0")/repo"
OUT=../out
mkdir -p "$OUT"
echo "master=$(git rev-parse HEAD)" > "$OUT/00-head.txt"
node --version >> "$OUT/00-head.txt"

run() {
  name="$1"; shift
  "$@" > "$OUT/$name.txt" 2>&1
  echo "$name exit=$?" >> "$OUT/00-summary.txt"
}

: > "$OUT/00-summary.txt"
run 01-crypto-unit pnpm --filter @password-manager/crypto run test
run 02-api-unit pnpm --filter @password-manager/api run test
run 03-web-unit pnpm --filter @password-manager/web run test
run 04-integration pnpm test:integration
run 05-audit-prod pnpm audit --prod --audit-level high
run 06-gitleaks gitleaks detect --redact -c .gitleaks.toml --log-opts=--all
run 07-validate-checklist node scripts/qa/validate-checklist.mjs tests/security/NEGATIVE_TEST_CHECKLIST.md
run 08-scan-test-data node scripts/qa/scan-test-data.mjs
run 09-web-lint pnpm --filter @password-manager/web run lint
run 10-typecheck pnpm typecheck
echo done >> "$OUT/00-summary.txt"
