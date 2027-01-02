#!/bin/bash
R=zeldadil/password-manager
for r in 53284510589 53288227508 53263905749; do
  n=$(gh api repos/$R/actions/runs/$r --jq .run_attempt)
  echo "== run $r attempts=$n"
  for a in $(seq 1 $n); do
    gh api repos/$R/actions/runs/$r/attempts/$a/jobs --jq ".jobs[]|select(.name==\"e2e\")|\"attempt $a job \(.id) \(.conclusion) \(.started_at) -> \(.completed_at) steps: \([.steps[]|select(.name==\"E2E tests\")|.conclusion+\" \"+(.started_at//\"\")+\" \"+(.completed_at//\"\")]|join(\",\"))\""
  done
done
