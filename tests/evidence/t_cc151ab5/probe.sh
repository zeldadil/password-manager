#!/bin/bash
# Step/job timeout probe (draft PR #300, workflow qa-timeout-probe.yml): step conclusions + log excerpts.
R=zeldadil/password-manager
RUN=${1:-53292236104}
OUT=ci-timeout-probe.txt
echo "# qa-timeout-probe run $RUN (draft PR #300)" > $OUT
gh api repos/$R/actions/runs/$RUN/jobs --jq '.jobs[]|"job \(.name) id=\(.id) conclusion=\(.conclusion)\n" + ([.steps[]|"   \(.number) \(.name): \(.conclusion) \(.started_at) -> \(.completed_at)"]|join("\n"))' >> $OUT
for j in $(gh api repos/$R/actions/runs/$RUN/jobs --jq '.jobs[].id'); do
  gh api repos/$R/actions/jobs/$j/logs > /tmp/pl.$$ 2>/dev/null
  echo "-- job $j log sha256 $(sha256sum < /tmp/pl.$$ | cut -c1-64), relevant lines:" >> $OUT
  grep -aE "QA-PROBE|timed out|exceeded|cancel|##\[error\]|No files were found" /tmp/pl.$$ | grep -av "echo " | cut -c1-200 >> $OUT
done
rm -f /tmp/pl.$$
cat $OUT
