#!/usr/bin/env bash
# QA t_9bf1a659: final runs on the reviewed tree (origin/master + PR #297 head 1c5fbb3).
set -u
W="$(cd "$(dirname "$0")" && pwd)"
cd "$W"
bash run-probe.sh ev/final-probe-chromium.txt "Q[1-5] " web-chromium
bash run-probe.sh ev/final-probe-firefox.txt "Q[1-5] " web-firefox
EXTRA="--repeat-each=5" bash run-probe.sh ev/final-q4-repeat5.txt "Q4 " web-chromium web-firefox
SPEC=tests/e2e/web/import.spec.ts bash run-probe.sh ev/final-pr-import-spec.txt "." web-chromium web-firefox
echo done
