#!/bin/bash
# Explain the e2e duration: per-project and per-spec-file time over 5 recent green jobs,
# plus the phase split (setup / browser install / webServer start / tests).
R=zeldadil/password-manager
JOBS="165021861309 165007913084 165001629653 164995507673 164991934397"
mkdir -p logs
OUT=duration-breakdown.txt
: > $OUT
for j in $JOBS; do
  [ -s logs/$j.txt ] && [ "$(wc -c < logs/$j.txt)" -gt 10000 ] || gh api repos/$R/actions/jobs/$j/logs > logs/$j.txt
done
echo "# e2e duration breakdown — 5 green jobs: $JOBS" >> $OUT
echo "# log sha256:" >> $OUT
sha256sum $(for j in $JOBS; do echo logs/$j.txt; done) >> $OUT
echo >> $OUT
echo "## Phases per job (seconds)" >> $OUT
echo "job | job total | install browsers | E2E step | webServer start (step start -> 'Running N tests') | tests (first -> last result)" >> $OUT
for j in $JOBS; do
  gh api repos/$R/actions/jobs/$j --jq '[(.completed_at|fromdate)-(.started_at|fromdate), ([.steps[]|select(.name|startswith("Install Playwright"))|(.completed_at|fromdate)-(.started_at|fromdate)][0]), ([.steps[]|select(.name=="E2E tests")|(.completed_at|fromdate)-(.started_at|fromdate)][0]), ([.steps[]|select(.name=="E2E tests")|.started_at][0])]|@tsv' > /tmp/ph.$$
  read tot inst e2e st < /tmp/ph.$$
  run_ts=$(grep -a -m1 'Running [0-9]* tests using' logs/$j.txt | cut -c1-19)
  first_ts=$(grep -aE '\[(web-)?(chromium|firefox|webkit)\] ›' logs/$j.txt | head -1 | cut -c1-19)
  last_ts=$(grep -aE '\[(web-)?(chromium|firefox|webkit)\] ›' logs/$j.txt | tail -1 | cut -c1-19)
  ws=$(( $(date -d "${run_ts}Z" +%s) - $(date -d "$st" +%s) ))
  tt=$(( $(date -d "${last_ts}Z" +%s) - $(date -d "${run_ts}Z" +%s) ))
  echo "$j | $tot | $inst | $e2e | $ws | $tt" >> $OUT
done
rm -f /tmp/ph.$$
echo >> $OUT
echo "## Per project (sum of test durations, seconds; mean over the 5 jobs)" >> $OUT
cat $(for j in $JOBS; do echo logs/$j.txt; done) | grep -aE '^\S+ +[✓✘-] +[0-9]+ \[(web-)?(chromium|firefox|webkit)\] ›' > /tmp/all.$$
awk -v N=5 '{ match($0, /\[[a-z-]+\]/); p=substr($0,RSTART+1,RLENGTH-2); t=0; if (match($0, /\(([0-9.]+)(m?s)\)$/)) { s=substr($0,RSTART+1,RLENGTH-2); if (s ~ /ms$/) t=s/1000; else if (s ~ /m$/) t=s*60; else t=s+0 } tot[p]+=t; n[p]++; all+=t } END { for (k in tot) printf "%-13s tests/run=%3d  %6.1f s  (%4.1f%%)\n", k, n[k]/N, tot[k]/N, 100*tot[k]/all; printf "TOTAL %.1f s/run\n", all/N }' /tmp/all.$$ | sort >> $OUT
echo >> $OUT
echo "## Per spec file, all engines (mean s/run, top 15)" >> $OUT
awk -v N=5 '{ match($0, /› tests\/e2e\/[^:]+/); f=substr($0,RSTART+2,RLENGTH-2); t=0; if (match($0, /\(([0-9.]+)(m?s)\)$/)) { s=substr($0,RSTART+1,RLENGTH-2); if (s ~ /ms$/) t=s/1000; else if (s ~ /m$/) t=s*60; else t=s+0 } tot[f]+=t; all+=t } END { for (k in tot) printf "%7.1f s  %4.1f%%  %s\n", tot[k]/N, 100*tot[k]/all, k }' /tmp/all.$$ | sort -rn | head -15 >> $OUT
echo >> $OUT
echo "## Slowest single tests (mean s over the 5 jobs, top 12)" >> $OUT
awk -v N=5 '{ t=0; if (match($0, /\(([0-9.]+)(m?s)\)$/)) { s=substr($0,RSTART+1,RLENGTH-2); if (s ~ /ms$/) t=s/1000; else if (s ~ /m$/) t=s*60; else t=s+0 } sub(/ \([0-9.]+m?s\)$/, ""); sub(/^\S+ +[✓✘-] +[0-9]+ /, ""); tot[$0]+=t } END { for (k in tot) printf "%6.1f  %s\n", tot[k]/N, substr(k,1,150) }' /tmp/all.$$ | sort -rn | head -12 >> $OUT
rm -f /tmp/all.$$
cat $OUT
