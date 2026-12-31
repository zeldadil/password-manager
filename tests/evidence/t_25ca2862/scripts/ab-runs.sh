#!/usr/bin/env bash
# Before/after measurement of the WHOLE api integration suite (`vitest run` in
# apps/services/api, the command CI's `pnpm test:integration` runs there).
#
# Runs are INTERLEAVED (before, after, before, after, ...) so that host-load
# drift (other agents share this 4-vCPU VM) hits both series alike.
#   before = a clean checkout of master (path given as BEFORE_REPO)
#   after  = this branch (the repo this script lives in)
# Each run writes a vitest JSON report, its log, and one TSV line:
#   series  i  exit-code  wall-clock-s  loadavg-1min-at-start
#
# With LOAD=1, a background loop writes and fsyncs 256 MiB files on the same
# filesystem as the test DBs (os.tmpdir() = $TMPDIR) for the whole series, to
# emulate a CI runner with slow disk commits (same method as t_d1de2712).
# SERIES=after runs only the branch (used for the 5x AC3 series).
#
# Usage: BEFORE_REPO=/abs/master/checkout LOAD=0|1 [SERIES=both|after] ab-runs.sh N /abs/OUTDIR
set -u
N="$1"; OUT="$2"
HERE="$(cd "$(dirname "$0")" && pwd)"
AFTER_API="$(cd "$HERE/../../../../apps/services/api" && pwd)"
SERIES="${SERIES:-both}"
SCR="${TMPDIR:-/tmp}/t_25ca2862-io-$$"
mkdir -p "$OUT/before" "$OUT/after" "$SCR"
BG=""
if [ "${LOAD:-0}" = "1" ]; then
  ( while [ ! -e "$SCR/stop" ]; do dd if=/dev/zero of="$SCR/ballast.bin" bs=1M count=256 conv=fsync status=none; done ) &
  BG=$!
fi
run_one() { # series api-dir i
  local s="$1" api="$2" i="$3" t0 t1 rc la
  la=$(cut -d' ' -f1 /proc/loadavg)
  t0=$(date +%s.%N)
  ( cd "$api" && npx vitest run --reporter=json --outputFile="$OUT/$s/run-$i.json" > "$OUT/$s/run-$i.log" 2>&1 )
  rc=$?
  t1=$(date +%s.%N)
  printf '%s\t%s\t%s\t%s\t%s\n' "$s" "$i" "$rc" "$(echo "$t1 - $t0" | bc)" "$la" | tee -a "$OUT/runs.tsv"
}
for i in $(seq 1 "$N"); do
  if [ "$SERIES" = "both" ]; then run_one before "$BEFORE_REPO/apps/services/api" "$i"; fi
  run_one after "$AFTER_API" "$i"
done
if [ -n "$BG" ]; then touch "$SCR/stop"; wait "$BG"; : > "$SCR/ballast.bin"; fi
echo done
