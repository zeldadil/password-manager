#!/bin/bash
# The 3 green e2e runs on PR #299 head 54d5203: e2e job + step durations, engine verdicts, secret-scan note.
R=zeldadil/password-manager
OUT=ci-green-runs.txt
echo "# green e2e runs on PR #299 head 54d5203 (caps: job 35 min, install 5, E2E step 27, globalTimeout 25)" > $OUT
for RUN in 53292517890 53292544320 53292547476; do
  gh api repos/$R/actions/runs/$RUN --jq '"run \(.id) event=\(.event) branch=\(.head_branch) sha=\(.head_sha[0:7]) conclusion=\(.conclusion)"' >> $OUT
  gh api repos/$R/actions/runs/$RUN/jobs --jq '.jobs[]|select(.name=="e2e")|"  e2e job \(.id) \(.conclusion) \(((.completed_at|fromdate)-(.started_at|fromdate))) s; " + ([.steps[]|select(.name|test("^(Install Playwright|E2E tests|Upload Playwright)"))|"\(.name|split(" (")[0])=\(.conclusion) \(((.completed_at|fromdate)-(.started_at|fromdate))) s"]|join("; "))' >> $OUT
  gh api repos/$R/actions/runs/$RUN/jobs --jq '"  other jobs not success: " + ([.jobs[]|select(.conclusion!="success")|"\(.name)=\(.conclusion)"]|join(", "))' >> $OUT
  J=$(gh api repos/$R/actions/runs/$RUN/jobs --jq '.jobs[]|select(.name=="e2e")|.id')
  gh api repos/$R/actions/jobs/$J/logs > /tmp/g.$$
  echo "  log sha256 $(sha256sum < /tmp/g.$$ | cut -c1-64)" >> $OUT
  grep -aE "^\S+ (PASS|FAIL) (web-)?(chromium|firefox|webkit):|[0-9]+ passed \(|Run ended" /tmp/g.$$ | sed 's/\x1b\[[0-9;]*m//g' | cut -c30-200 | sed 's/^/    /' >> $OUT
done
rm -f /tmp/g.$$
echo "# secret-scan on the two workflow_dispatch runs: gitleaks scans the full history on that event; findings are in tests/evidence/t_9153d518/README.md (commit 3850f4a) and tests/evidence/t_2d3834a5/qa-review/mutate.py (commit 35736cf), not in this PR's commits (PR run 53292517890 secret-scan = success)." >> $OUT
cat $OUT
