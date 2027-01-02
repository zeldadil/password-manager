#!/bin/bash
# List e2e job step timings for recent CI runs (all attempts).
R=zeldadil/password-manager
OUT=${1:-e2e-durations.tsv}
echo -e "run\tattempt\tevent\tsha\tjob\tconclusion\tjob_min\tsteps(name=sec)" > $OUT
gh api "repos/$R/actions/workflows/ci.yml/runs?per_page=60" --jq '.workflow_runs[]|"\(.id) \(.run_attempt) \(.event) \(.head_sha[0:7])"' | while read id n ev sha; do
  for a in $(seq 1 $n); do
    gh api repos/$R/actions/runs/$id/attempts/$a/jobs --jq ".jobs[]|select(.name==\"e2e\")|[\"$id\",\"$a\",\"$ev\",\"$sha\",(.id|tostring),(.conclusion//\"running\"),(if .completed_at then (((.completed_at|fromdate)-(.started_at|fromdate))/60|floor|tostring) else \"-\" end),([.steps[]|select(.completed_at!=null and .started_at!=null)|select(((.completed_at|fromdate)-(.started_at|fromdate))>20)|\"\(.name)=\((.completed_at|fromdate)-(.started_at|fromdate))\"]|join(\"; \"))]|@tsv" >> $OUT
  done
done
wc -l $OUT
