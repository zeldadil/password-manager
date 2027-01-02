#!/usr/bin/env bash
# t_4141f45e — reference: duration of the single `e2e` job (old design) on the last
# green master runs of ci.yml, from the GitHub API.
# usage: bash old-e2e-reference.sh [count]
set -euo pipefail
R=zeldadil/password-manager
n=${1:-10}
printf 'run\thead\tcreated\te2e job s\t"E2E tests" step s\tbrowser install step s\n'
gh api "repos/$R/actions/workflows/ci.yml/runs?branch=master&status=success&per_page=$n" --jq '.workflow_runs[] | "\(.id) \(.head_sha[0:7]) \(.created_at)"' |
while read -r id sha created; do
  gh api "repos/$R/actions/runs/$id/jobs?per_page=100" | jq -r --arg id "$id" --arg sha "$sha" --arg c "$created" '
    def secs(a; b): ((b | fromdateiso8601) - (a | fromdateiso8601));
    .jobs[] | select(.name == "e2e") |
    [ $id, $sha, $c, (secs(.started_at; .completed_at) | tostring),
      ([.steps[] | select(.name == "E2E tests") | secs(.started_at; .completed_at)] | first // "-" | tostring),
      ([.steps[] | select(.name | startswith("Install Playwright browsers")) | secs(.started_at; .completed_at)] | first // "-" | tostring)
    ] | @tsv'
done
