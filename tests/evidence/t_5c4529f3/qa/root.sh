#!/bin/bash
# QA: N consecutive root `pnpm test:integration` runs (exact CI command) on PR #172 head.
set -u
S=/home/sap/.hermes/profiles/qa/cache/scratch/t_5c4529f3
R=$S/repo
OUT=$S/ev
N=${1:-3}
i=${2:-1}
export PATH=$S/shim:$PATH
cd "$R" || exit 2
echo "HEAD=$(git rev-parse HEAD) node=$(node --version) pnpm=$(pnpm --version) start=$i" | tee -a "$OUT/root-summary.txt"
git status --short | tee -a "$OUT/root-summary.txt"
while [ "$i" -le "$N" ]; do
  f="$OUT/root-run$i.txt"
  start=$(date +%s); l0=$(cut -d' ' -f1 /proc/loadavg)
  pnpm test:integration > "$f" 2>&1
  rc=$?
  end=$(date +%s); l1=$(cut -d' ' -f1 /proc/loadavg)
  sed -i -E 's/\x1b\[[0-9;]*m//g' "$f"
  api=$(grep -E "apps/services/api test:integration: +Tests " "$f" | sed -E 's/.*Tests +//')
  web=$(grep -E "apps/web test:integration: +Tests " "$f" | sed -E 's/.*Tests +//')
  rootw=$(grep -E "^ +Tests " "$f" | tail -1 | sed -E 's/.*Tests +//')
  tos=$(grep -c "Test timed out" "$f")
  echo "run$i rc=$rc wall=$((end-start))s load=$l0->$l1 timeouts=$tos | api: $api | apps/web: $web | root web: $rootw" | tee -a "$OUT/root-summary.txt"
  i=$((i+1))
done
