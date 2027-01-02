#!/bin/bash
# Negative control (draft PR #300): e2e job log excerpt + uploaded artifact contents.
R=zeldadil/password-manager
RUN=53292236057
J=$(gh api repos/$R/actions/runs/$RUN/jobs --jq '.jobs[]|select(.name=="e2e")|.id')
OUT=ci-negative-control.txt
gh api repos/$R/actions/jobs/$J/logs > nc-log.txt
echo "# negative control: run $RUN (draft PR #300, head 4a12742), e2e job $J" > $OUT
echo "# job log sha256 $(sha256sum < nc-log.txt | cut -c1-64) bytes $(wc -c < nc-log.txt)" >> $OUT
gh api repos/$R/actions/jobs/$J --jq '"job \(.conclusion) \(.started_at) -> \(.completed_at)\n" + ([.steps[]|select(.number>=7 and .number<=11)|"   \(.number) \(.name): \(.conclusion) \(.started_at) -> \(.completed_at)"]|join("\n"))' >> $OUT
echo "-- log excerpt" >> $OUT
grep -aE "Running [0-9]+ tests|QA-HANG-PROBE|Timed out waiting|did not run|passed \(|Run ended|still running|##\[error\]|##\[notice\]|engine matrix|FAIL |PASS |Artifact .* uploaded|Uploaded bytes|Finished uploading|artifact" nc-log.txt | sed 's/\x1b\[[0-9;]*m//g' | LC_ALL=C tr -cd '\11\12\40-\176' | cut -c1-230 >> $OUT
AID=$(gh api repos/$R/actions/runs/$RUN/artifacts --jq '.artifacts[]|select(.name=="playwright-report")|.id')
echo "-- artifact playwright-report id=$AID" >> $OUT
gh api repos/$R/actions/artifacts/$AID/zip > nc-artifact.zip
echo "zip sha256 $(sha256sum < nc-artifact.zip | cut -c1-64) bytes $(wc -c < nc-artifact.zip)" >> $OUT
unzip -l nc-artifact.zip | awk '{print $1, $4}' | grep -vE "^-|^Length|^ *$" | grep -E "index.html|report.json|stuck-tests|engine-matrix|qa-hang|trace.zip|video|\.png|error-context" | head -30 >> $OUT
echo "-- stuck-tests.json from the artifact" >> $OUT
unzip -p nc-artifact.zip test-results/stuck-tests.json >> $OUT
echo "-- report.json stats/errors from the artifact" >> $OUT
unzip -p nc-artifact.zip test-results/report.json | jq -c '{stats, errors:[.errors[].message]}' >> $OUT
cat $OUT
