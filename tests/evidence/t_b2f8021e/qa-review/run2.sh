set -u
S=/home/sap/.hermes/profiles/qa/cache/scratch/rv291
cd $S/c1/apps/services/api
echo "== implementer mutants (re-run)"
bash ../../../tests/evidence/t_b2f8021e/mutants.sh $S/impl-mutants-rerun.txt > /dev/null 2>&1; echo "rc=$?"
cat $S/impl-mutants-rerun.txt
echo "== qa mutants"
bash $S/qa-mutants.sh $S/qa-mutants-out.txt > /dev/null 2>&1; echo "rc=$?"
cat $S/qa-mutants-out.txt
echo "== prod entry probe"
head -256 tests/production-logging.test.ts > tests/qa-probe-reuse-prod.test.ts
cat $S/probe-tail.ts >> tests/qa-probe-reuse-prod.test.ts
: > $S/probe-out.jsonl
QA_PROBE_OUT=$S/probe-out.jsonl npx vitest run tests/qa-probe-reuse-prod.test.ts -t 'QA-PROBE' > $S/probe-vitest.txt 2>&1; echo "probe rc=$?"
sed 's/\x1b\[[0-9;]*m//g' $S/probe-vitest.txt | grep -E 'Tests |✓|×|Error' | head
cat $S/probe-out.jsonl
rm tests/qa-probe-reuse-prod.test.ts
echo "git status after: [$(git status --porcelain)]"
