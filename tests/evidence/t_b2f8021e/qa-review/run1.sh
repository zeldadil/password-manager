set -uo pipefail
cd /home/sap/.hermes/profiles/qa/cache/scratch/rv291/c1
node --version
grep packageManager package.json
pnpm --version
pnpm install --frozen-lockfile > ../install.txt 2>&1; echo "install rc=$?"; tail -3 ../install.txt
cd apps/services/api
pnpm typecheck > ../../../../typecheck.txt 2>&1; echo "typecheck rc=$?"; tail -3 ../../../../typecheck.txt
npx vitest run > ../../../../api-full.txt 2>&1; echo "api full rc=$?"
sed 's/\x1b\[[0-9;]*m//g' ../../../../api-full.txt | grep -E '^\s+(Test Files|Tests) '
npx vitest run tests/auth/refresh-reuse.test.ts --reporter=verbose > ../../../../reuse-verbose.txt 2>&1; echo "reuse rc=$?"
sed 's/\x1b\[[0-9;]*m//g' ../../../../reuse-verbose.txt | grep -E '✓|×|Tests '
