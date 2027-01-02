#!/usr/bin/env bash
# QA t_9bf1a659: heap spike S2 (flat preview strings) — does the decoded CSV leave the heap on the report screen?
set -u
W="$(cd "$(dirname "$0")" && pwd)"
cd "$W"
SNAP=<scratch>/t9bf-snap-s2
mkdir -p "$SNAP"
git -C repo checkout -q -- apps/web/src
node mutate.mjs repo S2_flat_preview_strings > ev/spike-s2.txt
QA_SNAPSHOT_DIR="$SNAP" bash run-probe.sh ev/spike-s2-q1-chromium.txt "Q1 " web-chromium
git -C repo checkout -q -- apps/web/src
echo "clean after spike: [$(git -C repo status --porcelain -- apps/web/src)]" >> ev/spike-s2.txt
for f in "$SNAP"/*.heapsnapshot; do
  mk=$(basename "$f" .heapsnapshot); mk=${mk#report-}
  node retainers.mjs "$f" "$mk" >> ev/spike-s2.txt 2>&1
done
cat ev/spike-s2.txt
