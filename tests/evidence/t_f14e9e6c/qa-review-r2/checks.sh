cd /home/sap/.hermes/profiles/qa/cache/scratch/f14-r2/wt
O=/home/sap/.hermes/profiles/qa/cache/scratch/f14-r2/out
echo "HEAD=$(git rev-parse HEAD) node=$(node --version)" > $O/qa-r2-checks.txt
(cd apps/web && pnpm exec vitest run > $O/qa-r2-web-unit-full.txt 2>&1); echo "web unit exit $?" >> $O/qa-r2-checks.txt
pnpm typecheck > $O/qa-r2-typecheck.txt 2>&1; echo "typecheck exit $?" >> $O/qa-r2-checks.txt
pnpm lint > $O/qa-r2-lint.txt 2>&1; echo "lint exit $?" >> $O/qa-r2-checks.txt
pnpm exec playwright test --project=web-chromium --project=web-firefox tests/e2e/web/tags.spec.ts > $O/qa-r2-e2e-tags.txt 2>&1; echo "e2e tags chromium+firefox exit $?" >> $O/qa-r2-checks.txt
git status --porcelain >> $O/qa-r2-checks.txt
echo done >> $O/qa-r2-checks.txt
