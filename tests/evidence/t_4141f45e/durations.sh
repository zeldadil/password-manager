#!/usr/bin/env bash
# t_4141f45e — durations of the e2e check (3 engine jobs + the e2e aggregator) for the
# given ci.yml run ids, from the GitHub API (latest attempt of each run).
# usage: bash durations.sh <run-id> [<run-id> …]
# Prints one TSV block per run: job, conclusion, start, end, seconds, and the seconds of
# the steps that matter; then the e2e check wall time = e2e.completed − first engine start.
set -euo pipefail
R=zeldadil/password-manager
for run in "$@"; do
  meta=$(gh api "repos/$R/actions/runs/$run" --jq '"\(.id)\t\(.event)\t\(.head_sha[0:7])\t\(.run_attempt)\t\(.conclusion)\t\(.created_at)"')
  echo "run	$meta"
  gh api "repos/$R/actions/runs/$run/jobs?per_page=100" --jq '
    def secs(a; b): ((b | fromdateiso8601) - (a | fromdateiso8601));
    .jobs[] | select(.name | test("^e2e")) |
    [ .name, .conclusion, .started_at, .completed_at, (secs(.started_at; .completed_at) | tostring),
      ( [ .steps[] | select(.name | test("Install dependencies|Pull the Playwright|image matches|E2E tests|Merge the engine|per-engine verdict|Every engine|Download the engine")) |
          "\(.name | sub(" \\(.*\\)$"; "") | sub("Install dependencies.*"; "install") | sub("Pull the Playwright.*"; "pull") | sub("Playwright image matches.*"; "imagecheck") | sub("E2E tests.*"; "tests") | sub("Merge the engine.*"; "merge") | sub("E2E per-engine verdict.*"; "verdict") | sub("Every engine.*"; "allgreen") | sub("Download the engine.*"; "download"))=\(if .started_at and .completed_at then secs(.started_at; .completed_at) else "-" end)/\(.conclusion)" ] | join(" ") )
    ] | @tsv'
  gh api "repos/$R/actions/runs/$run/jobs?per_page=100" --jq '
    def t: fromdateiso8601;
    ([.jobs[] | select(.name | startswith("e2e-engine")) | .started_at | t] | min) as $s |
    ([.jobs[] | select(.name == "e2e") | .completed_at | t] | max) as $e |
    ([.jobs[] | select(.name == "install-lockfile") | .started_at | t] | min) as $i |
    "wall\te2e check (first engine start → e2e end) \($e - $s) s\trun start (install-lockfile) → e2e end \($e - $i) s"'
  echo
done
