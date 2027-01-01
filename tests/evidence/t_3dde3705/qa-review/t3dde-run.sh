set -uo pipefail
D=/home/sap/.hermes/profiles/qa/cache/scratch/rv276-a
S=/home/sap/.hermes/profiles/qa/cache/scratch
cd "$D/apps/services/api"
echo "HEAD $(git rev-parse HEAD) node $(node --version)"
npx vitest run tests/production-logging.test.ts tests/auth/prelogin-trust-proxy.test.ts > $S/t3dde-focused.txt 2>&1; echo "focused rc=$?"
tail -6 $S/t3dde-focused.txt
pnpm run typecheck > $S/t3dde-tc.txt 2>&1; echo "typecheck rc=$?"; tail -3 $S/t3dde-tc.txt
npx vitest run > $S/t3dde-full.txt 2>&1; echo "full rc=$?"
sed -E 's/\x1b\[[0-9;]*m//g' $S/t3dde-full.txt | grep -E "Test Files|Tests |FAIL|timed out" | head -20
