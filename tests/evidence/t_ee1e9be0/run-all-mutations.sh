#!/usr/bin/env bash
# Baseline (no mutation) then mutation run, both on web-chromium.
set -u
HERE="tests/evidence/t_ee1e9be0"
MUTATION_OUT="$HERE/mutation-baseline.txt" bash "$HERE/run-mutations.sh" --baseline
MUTATION_OUT="$HERE/mutation-results.txt" bash "$HERE/run-mutations.sh"
