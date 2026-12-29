#!/bin/bash
# Independent re-run of PR #194 suites (qa review t_5ab15091)
set -u
cd /home/sap/.hermes/profiles/qa/cache/scratch/r5ab/repo
OUT=/home/sap/.hermes/profiles/qa/cache/scratch/r5ab/out
mkdir -p "$OUT"
echo "head $(git rev-parse HEAD) master $(git rev-parse origin/master) node $(node --version) pnpm $(pnpm --version)" > "$OUT/00-header.txt"
cd apps/web
npx vitest run src/pages/ChangePasswordPage.bound.test.tsx src/pages/ChangePasswordPage.test.tsx src/auth/changePassword.test.ts > "$OUT/01-targeted.txt" 2>&1; echo "targeted rc $?"
pnpm test > "$OUT/02-web-test.txt" 2>&1; echo "web test rc $?"
pnpm typecheck > "$OUT/03-typecheck.txt" 2>&1; echo "typecheck rc $?"
pnpm lint > "$OUT/04-lint.txt" 2>&1; echo "lint rc $?"
pnpm test:a11y > "$OUT/05-a11y.txt" 2>&1; echo "a11y rc $?"
cd ../..
npx vitest run --config tests/integration/web/vitest.config.ts tests/integration/web/pm-v1-change-password-bound.integration.test.tsx > "$OUT/06-integ-bound.txt" 2>&1; echo "integ bound rc $?"
