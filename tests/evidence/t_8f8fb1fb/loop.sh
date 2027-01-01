#!/usr/bin/env bash
# FE-003k flake check: run the new spec N times, optionally under CPU load.
# Usage: loop.sh <repo> <runs> <hogs>
set -u
repo=$1; runs=$2; hogs=$3
cd "$repo"
pids=()
for _ in $(seq 1 "$hogs"); do timeout 3000 sh -c 'while :; do :; done' & pids+=($!); done
fail=0
for i in $(seq 1 "$runs"); do
  out=$(npx vitest run --config tests/integration/web/vitest.config.ts tests/integration/web/vault-flows.integration.test.tsx 2>&1)
  line=$(printf '%s\n' "$out" | grep -E '^ +Tests ' | tail -1)
  dur=$(printf '%s\n' "$out" | grep -E '^ +Duration' | tail -1)
  acts=$(printf '%s\n' "$out" | grep -c 'not wrapped in act')
  case "$line" in *failed*) fail=$((fail+1));; esac
  echo "run $i: $line |$dur | act-warnings=$acts"
done
for p in "${pids[@]}"; do kill "$p" 2>/dev/null; done
echo "TOTAL: $fail failed / $runs runs (hogs=$hogs, nproc=$(nproc))"
