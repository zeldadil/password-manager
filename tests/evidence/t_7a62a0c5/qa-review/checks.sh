set -uo pipefail
S=/home/sap/.hermes/profiles/qa/cache/scratch/rv294
A=$S/repo/apps/services/api
cd "$A"
strip() { sed -E 's/\x1b\[[0-9;]*m//g'; }
for i in 1 2 3 4 5; do
  npx vitest run tests/ops-backup-restore-pins.test.ts > "$S/rep.txt" 2>&1; rc=$?
  echo "pins repeat $i rc=$rc $(strip < "$S/rep.txt" | grep -E '^\s+Tests ' | tail -1)"
done
npx vitest run > "$S/api-full.txt" 2>&1; echo "api full rc=$? $(strip < "$S/api-full.txt" | grep -E '^\s+(Test Files|Tests) ' | tr -s ' ' | tr '\n' ' ')"
cd "$S/repo"
pnpm -r run typecheck > "$S/typecheck.txt" 2>&1; echo "typecheck rc=$?"
pnpm --filter ./apps/services/api exec eslint tests/ops-backup-restore-pins.test.ts > "$S/eslint.txt" 2>&1; echo "eslint pins rc=$? $(tail -3 "$S/eslint.txt" | tr '\n' ' ')"
node scripts/qa/scan-test-data.mjs > "$S/scan.txt" 2>&1; echo "scan-test-data rc=$? $(tail -2 "$S/scan.txt" | tr '\n' ' ')"
gitleaks detect --redact -c .gitleaks.toml --log-opts="origin/master..pr294" > "$S/gl.txt" 2>&1; echo "gitleaks range rc=$? $(tail -1 "$S/gl.txt")"
