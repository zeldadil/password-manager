#!/usr/bin/env bash
# Run the ROOT web integration suite (`pnpm test:integration:web`, the second
# half of CI's `pnpm test:integration`) N times under the same fsync load as
# ab-runs.sh. This branch does not change those files (they open their own
# DBs, outside apps/services/api); the series records how they behave.
# Usage: web-runs.sh N /abs/OUTDIR
set -u
N="$1"; OUT="$2"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../../.." && pwd)"
SCR="${TMPDIR:-/tmp}/t_25ca2862-io-web-$$"
mkdir -p "$OUT" "$SCR"
( while [ ! -e "$SCR/stop" ]; do dd if=/dev/zero of="$SCR/ballast.bin" bs=1M count=256 conv=fsync status=none; done ) &
BG=$!
cd "$ROOT"
for i in $(seq 1 "$N"); do
  la=$(cut -d' ' -f1 /proc/loadavg)
  t0=$(date +%s.%N)
  npx vitest run --config tests/integration/web/vitest.config.ts > "$OUT/run-$i.log" 2>&1
  rc=$?
  t1=$(date +%s.%N)
  printf 'web\t%s\t%s\t%s\t%s\t%s\n' "$i" "$rc" "$(echo "$t1 - $t0" | bc)" "$la" \
    "$(sed 's/\x1b\[[0-9;]*m//g' "$OUT/run-$i.log" | grep -aE '^ +Tests ' | tr -s ' ')" | tee -a "$OUT/runs.tsv"
done
touch "$SCR/stop"; wait "$BG"; : > "$SCR/ballast.bin"
