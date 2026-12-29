#!/bin/bash
# QA A/B for t_5c4529f3: master vitest config vs PR #172 config, same CPU contention
# (1 core via taskset, 4 vitest workers). Transcripts as .txt.
set -u
S=/home/sap/.hermes/profiles/qa/cache/scratch/t_5c4529f3
R=$S/repo
OUT=$S/ev
mkdir -p "$OUT"
export PATH=$S/shim:$PATH
cd "$R/apps/services/api" || exit 2
CFG=vitest.config.ts
git -C "$R" show pr172:apps/services/api/$CFG > $S/cfg.pr || exit 3
git -C "$R" show origin/master:apps/services/api/$CFG > $S/cfg.master || exit 3
sha256sum $S/cfg.pr $S/cfg.master | tee "$OUT/ab-configs.sha256.txt"
for variant in master pr master pr; do
  cp "$S/cfg.$variant" "$CFG"
  n=$(ls "$OUT" | grep -c "^ab-$variant-" )
  f="$OUT/ab-$variant-$((n+1)).txt"
  start=$(date +%s)
  taskset -c 0 npx vitest run --maxWorkers=4 > "$f" 2>&1
  rc=$?
  end=$(date +%s)
  sed -i -E 's/\x1b\[[0-9;]*m//g' "$f"
  summary=$(grep -E "^ +Tests " "$f" | tail -1)
  tos=$(grep -c "Test timed out" "$f")
  echo "$variant run$((n+1)) rc=$rc wall=$((end-start))s timeouts=$tos $summary" | tee -a "$OUT/ab-summary.txt"
done
cp "$S/cfg.pr" "$CFG"
git -C "$R" status --short
