#!/usr/bin/env bash
# QA t_9bf1a659: (1) Q4 x5 per engine with page-side fetch timestamps; (2) heap spike: preview state dropped on the report.
set -u
W="$(cd "$(dirname "$0")" && pwd)"
cd "$W"
EXTRA="--repeat-each=5" bash run-probe.sh ev/final-q4-repeat5-v2.txt "Q4 " web-chromium web-firefox
git -C repo checkout -q -- apps/web/src
node mutate.mjs repo S1_drop_preview_on_report > ev/spike-s1.txt
bash run-probe.sh ev/spike-s1-q1-chromium.txt "Q1 " web-chromium
git -C repo checkout -q -- apps/web/src
echo "clean after spike: [$(git -C repo status --porcelain -- apps/web/src)]" >> ev/spike-s1.txt
echo done
