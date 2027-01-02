set -euo pipefail
S=/home/sap/.hermes/profiles/qa/cache/scratch/rv294
A=$S/repo/apps/services/api
mv "$A/tests/ops-backup-restore-pins.test.ts" "$S/pins.bak.ts"
set +e
python3 "$S/qa-mutants-294.py" "$A" Q1 Q2 Q4 Q5 Q5d Q5e Q6a Q6b > "$S/mutants-baseline-nopins.txt" 2>&1
rc=$?
set -e
mv "$S/pins.bak.ts" "$A/tests/ops-backup-restore-pins.test.ts"
echo "harness rc=$rc"
git -C "$S/repo" status --porcelain
cat "$S/mutants-baseline-nopins.txt"
