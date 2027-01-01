#!/usr/bin/env bash
# t_3dde3705 — full verification run; writes one file per check next to this script.
set -u
OUT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$OUT_DIR/../../.." && pwd)"
cd "$ROOT/apps/services/api"
npx vitest run > "$OUT_DIR/01-api-vitest.txt" 2>&1; echo "exit=$?" >> "$OUT_DIR/01-api-vitest.txt"
pnpm typecheck > "$OUT_DIR/02-typecheck.txt" 2>&1; echo "exit=$?" >> "$OUT_DIR/02-typecheck.txt"
cd "$ROOT"
node scripts/qa/scan-test-data.mjs > "$OUT_DIR/03-scan-test-data.txt" 2>&1; echo "exit=$?" >> "$OUT_DIR/03-scan-test-data.txt"
gitleaks detect --source . --log-opts="origin/master..HEAD" --redact > "$OUT_DIR/04-gitleaks-branch.txt" 2>&1; echo "exit=$?" >> "$OUT_DIR/04-gitleaks-branch.txt"
gitleaks detect --no-git --source apps/services/api/src --redact > "$OUT_DIR/05-gitleaks-src-nogit.txt" 2>&1; echo "exit=$?" >> "$OUT_DIR/05-gitleaks-src-nogit.txt"
gitleaks detect --no-git --source apps/services/api/tests/production-logging.test.ts --redact >> "$OUT_DIR/05-gitleaks-src-nogit.txt" 2>&1; echo "exit=$?" >> "$OUT_DIR/05-gitleaks-src-nogit.txt"
