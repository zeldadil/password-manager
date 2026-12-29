#!/usr/bin/env bash
# QA baseline re-run for t_a2cc6e9c (PR #189). Usage: bash run-baseline.sh <repo> <outdir>
set -u
REPO="$1"; OUT="$2"
mkdir -p "$OUT"
cd "$REPO"
echo "head=$(git rev-parse HEAD) master=$(git rev-parse origin/master) node=$(node --version) pnpm=$(pnpm --version)" > "$OUT/00-header.txt"

run() { # name, dir, cmd...
  local name="$1" dir="$2"; shift 2
  ( cd "$dir" && "$@" ) > "$OUT/$name.txt" 2>&1
  echo "$name rc=$?" | tee -a "$OUT/00-header.txt"
}

run 01-crypto-unit packages/crypto npx vitest run
run 02-web-unit apps/web pnpm run test:unit
run 03-web-integration-change-pw . npx vitest run --config tests/integration/web/vitest.config.ts tests/integration/web/pm-v1-change-password.integration.test.tsx
run 04-web-integration-all . pnpm run test:integration:web
run 05-web-a11y apps/web pnpm run test:a11y
run 06-typecheck . pnpm -r run typecheck
run 07-web-lint apps/web pnpm run lint
run 08-web-build apps/web pnpm run build
run 09-gitleaks . gitleaks detect --source . --log-opts "origin/master..HEAD" --redact --no-banner
