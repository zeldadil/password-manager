set -uo pipefail
D=/home/sap/.hermes/profiles/qa/cache/scratch/rv276-a
S=/home/sap/.hermes/profiles/qa/cache/scratch
OUT=$S/t3dde-probe2-out.txt
: > "$OUT"
cp $S/qa-probe2-t3dde3705.test.ts "$D/apps/services/api/tests/"
cd "$D/apps/services/api"
QA_PROBE_OUT="$OUT" npx vitest run tests/qa-probe2-t3dde3705.test.ts > $S/t3dde-probe2-vitest.txt 2>&1
echo "vitest rc=$?"
rm tests/qa-probe2-t3dde3705.test.ts
cd "$D" && git status --porcelain
tail -6 $S/t3dde-probe2-vitest.txt
echo ===; cat "$OUT"
