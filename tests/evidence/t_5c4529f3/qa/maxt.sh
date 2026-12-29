#!/bin/bash
# per-test duration stats from stripped CI logs
cd "$(dirname "$0")"
for f in a1.txt a2.txt pri.txt pru.txt; do
  grep -E "apps/services/api test:(integration|unit): +[✓×] " "$f" | grep -vE "\.test\.ts \(" | grep -oE "[0-9]+ms$" | tr -d 'ms' | sort -n > "$f.durs"
  n=$(wc -l < "$f.durs")
  over1=$(awk '$1>1000' "$f.durs" | wc -l)
  over2=$(awk '$1>2000' "$f.durs" | wc -l)
  echo "$f tests_with_dur=$n max=$(tail -1 "$f.durs")ms p99=$(awk -v n="$n" 'NR==int(n*0.99){print}' "$f.durs")ms >1s=$over1 >2s=$over2"
done
