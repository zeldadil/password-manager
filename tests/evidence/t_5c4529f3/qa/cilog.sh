#!/bin/bash
# Build CI-log evidence excerpt (per-file durations, attempt 1 vs attempt 2 vs PR run, failure kinds)
S=/home/sap/.hermes/profiles/qa/cache/scratch/t_5c4529f3
cd "$S" || exit 2
O=ev/ci-log-analysis.txt
echo "Source logs (fetched via gh api repos/zeldadil/password-manager/actions/jobs/<id>/logs, sha256 of raw download):" > $O
sha256sum att1.txt att2.txt >> $O
echo "att1.txt = run 52542860182 attempt 1 job 162565161168 (integration, failure)" >> $O
echo "att2.txt = run 52542860182 attempt 2 job 162567075824 (integration, success)" >> $O
echo "pri.txt/pru.txt = PR #172 run 52557371967 integration job 162615546231 / unit job 162615546184 (ANSI-stripped, sha256 of stripped file)" >> $O
sha256sum pri.txt pru.txt >> $O
echo >> $O
echo "== attempt 1: failure kinds (12 failed tests)" >> $O
grep -oE "title=tests/[^,]+" att1.txt | sed 's/title=//' | sort -u | wc -l >> $O
grep -oE "::Error: [^%]+" att1.txt | sort | uniq -c >> $O
echo >> $O
echo "== per-file durations: file  attempt1  attempt2 (same SHA c1e7cc8, same config)" >> $O
grep -E "api test:integration: +[✓❯] tests/" a1.txt | sed -E 's/^.*integration: +. //' | awk '{print $1, $NF}' | sort -k1,1 > d1.txt
grep -E "api test:integration: +[✓❯] tests/" a2.txt | sed -E 's/^.*integration: +. //' | awk '{print $1, $NF}' | sort -k1,1 > d2.txt
join d1.txt d2.txt | column -t >> $O
echo >> $O
echo "== per-test durations reported by vitest (tests over the slow threshold only)" >> $O
bash maxt.sh >> $O
echo >> $O
echo "== folders.test.ts same tests, attempt 1 vs attempt 2" >> $O
grep -E "api test:integration: +[✓×] " a1.txt | sed -E 's/^.*integration: +//' | grep -E "soft-deletes|re-parents child|parentId would create a cycle|a non-member of the group" >> $O
grep -E "api test:integration: +[✓×] " a2.txt | sed -E 's/^.*integration: +//' | grep -E "soft-deletes|re-parents child|parentId would create a cycle|a non-member of the group" >> $O
echo >> $O
echo "== api totals" >> $O
grep -hE "apps/services/api test:(integration|unit): +(Tests|Duration) " a1.txt a2.txt pri.txt pru.txt | sed -E 's/^[0-9TZ:.-]+ //' >> $O
