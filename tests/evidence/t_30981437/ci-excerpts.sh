#!/usr/bin/env bash
# Build the CI excerpts for t_30981437 from the raw job logs (gh api .../actions/jobs/<id>/logs).
# Usage: bash ci-excerpts.sh <green.log> <red.log> <outdir>
set -eu
clean() { sed -E 's/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z //' "$1" | LC_ALL=C tr -cd '\11\12\40-\176' | sed -E 's/"test-secret-[0-9a-f]+"/"test-secret-<redacted>"/g'; }
clean "$1" | grep -E 'resource-form\.spec\.ts:[0-9]+:[0-9]+ |^ +[0-9]+ (passed|skipped|failed)' > "$3/ci-green-52742862523-excerpt.txt"
clean "$2" | grep -E 'resource-form\.spec\.ts:[0-9]+:[0-9]+ |^ +[0-9]+ (passed|skipped|failed)|Error: expect|> 144 ' > "$3/ci-red-negative-control-52742899691-excerpt.txt"
