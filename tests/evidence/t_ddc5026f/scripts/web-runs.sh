#!/usr/bin/env bash
# Run the ROOT web integration suite (`pnpm test:integration:web`) N times in a
# row from checkout ROOT, optionally under fsync load (same method as
# tests/evidence/t_25ca2862/scripts/web-runs.sh: a background loop writing and
# fsyncing 256 MiB files on the same filesystem as the test DBs).
# Appends one line per run to OUT/runs.tsv:
#   label  run  exit  wall_s  loadavg_1m  "Tests ..." line
# Usage: web-runs.sh LABEL N /abs/ROOT /abs/OUTDIR load|rest
set -u
LABEL="$1"; N="$2"; ROOT="$3"; OUT="$4"; MODE="$5"
SCR="${TMPDIR:-/tmp}/t_ddc5026f-io-$$"
mkdir -p "$OUT" "$SCR"
BG=""
if [ "$MODE" = load ]; then
  ( while [ ! -e "$SCR/stop" ]; do dd if=/dev/zero of="$SCR/ballast.bin" bs=1M count=256 conv=fsync status=none; done ) &
  BG=$!
fi
cd "$ROOT"
for i in $(seq 1 "$N"); do
  la=$(cut -d' ' -f1 /proc/loadavg)
  t0=$(date +%s.%N)
  pnpm test:integration:web > "$OUT/$LABEL-run-$i.log" 2>&1
  rc=$?
  t1=$(date +%s.%N)
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$LABEL" "$i" "$rc" "$(echo "$t1 - $t0" | bc)" "$la" \
    "$(sed 's/\x1b\[[0-9;]*m//g' "$OUT/$LABEL-run-$i.log" | grep -aE '^ +Tests ' | tr -s ' ')" | tee -a "$OUT/runs.tsv"
done
if [ -n "$BG" ]; then touch "$SCR/stop"; wait "$BG"; fi
: > "$SCR/ballast.bin" 2>/dev/null || true
