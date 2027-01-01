set -uo pipefail
D=/home/sap/.hermes/profiles/qa/cache/scratch/rv276-a
OUT=/home/sap/.hermes/profiles/qa/cache/scratch/t3dde-probe-out.txt
: > "$OUT"
cp /home/sap/.hermes/profiles/qa/cache/scratch/qa-probe-t3dde3705.test.ts "$D/apps/services/api/tests/"
cd "$D/apps/services/api"
QA_PROBE_OUT="$OUT" npx vitest run tests/qa-probe-t3dde3705.test.ts > /home/sap/.hermes/profiles/qa/cache/scratch/t3dde-probe-vitest.txt 2>&1
echo "vitest rc=$?"
rm tests/qa-probe-t3dde3705.test.ts
cd "$D" && git status --porcelain
tail -8 /home/sap/.hermes/profiles/qa/cache/scratch/t3dde-probe-vitest.txt
echo ===; cat "$OUT"
