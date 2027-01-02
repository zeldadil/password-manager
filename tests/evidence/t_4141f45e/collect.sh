#!/usr/bin/env bash
# t_4141f45e — regenerate the evidence files of this folder from the GitHub API and the
# job logs (run from the repository root; needs gh + jq + python3, and
# scripts/baseline-diff.py of the qa toolkit (Pillow) for the baseline table: pass its path
# as $1, or omit it to skip that table). The local probe files (check-image-local.txt,
# fonts-probe-excerpt.txt) come from a run of the guard in the pinned image on the qa host,
# see README §7; they are not regenerated here.
set -euo pipefail
D=tests/evidence/t_4141f45e
R=zeldadil/password-manager
GREEN="53320103470 53321161240 53322302823"
OTHER="53318379009 53318932050 53320118611"
MASTER_BEFORE=53312337889
bash $D/durations.sh $GREEN > $D/green-runs.tsv
bash $D/durations.sh $OTHER > $D/other-runs.tsv
bash $D/old-e2e-reference.sh 10 > $D/old-e2e-reference.tsv
python3 $D/stats.py > $D/stats.txt

# Job logs: sha256 + the verdict lines of every e2e aggregator and engine job.
out=$D/job-logs.txt
: > "$out"
for run in $GREEN $OTHER; do
  gh api "repos/$R/actions/runs/$run/jobs?per_page=100" --jq '.jobs[] | select(.name | startswith("e2e")) | "\(.id) \(.name)"' |
  while read -r id name; do
    log=$(mktemp)
    gh api "repos/$R/actions/jobs/$id/logs" > "$log"
    {
      echo "== run $run job $id $name  log sha256 $(sha256sum < "$log" | cut -c1-64)"
      grep -E '(PASS|FAIL) (web-)?(chromium|firefox|webkit):|engine matrix:|M[1-7]_[A-Z_]+ |^.{29}  [0-9]+ (passed|failed|flaky|skipped|did not run)|✘ |pixels \(ratio|Snapshot: |e2e-engine \(chromium, firefox, webkit\): |OK      font|PASS pinned image|Status: Downloaded' "$log" | cut -c30-240 || true
    } >> "$out"
    rm -f "$log"
  done
done

# The job-container attempt (visual-baselines run 53315989097): why it is a docker run.
id=$(gh api repos/$R/actions/runs/53315989097/jobs --jq '.jobs[0].id')
gh api "repos/$R/actions/jobs/$id/logs" | grep -E 'prebuild-install warn|gyp ERR! stack Error|ELIFECYCLE|Image: |Version: 2' | cut -c30-200 > $D/job-container-attempt.txt

# Same tests, same per-engine verdict: master (old single job) vs each green run.
bash $D/verify-test-set.sh $MASTER_BEFORE 53320103470 > $D/test-set-compare.txt
bash $D/verify-test-set.sh $MASTER_BEFORE 53321161240 > $D/test-set-compare-green2.txt
bash $D/verify-test-set.sh $MASTER_BEFORE 53322302823 > $D/test-set-compare-green3.txt

if [ -n "${1:-}" ]; then
  python3 "$1" . 152641f 0755fa6 "${TMPDIR:-/tmp}/t4141-bdiff" > $D/baseline-diff-vs-master.txt
fi
