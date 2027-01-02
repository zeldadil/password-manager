#!/usr/bin/env bash
# QA t_9bf1a659: final probe runs with the final probe revision (both engines).
set -u
W="$(cd "$(dirname "$0")" && pwd)"
cd "$W"
bash run-probe.sh ev/final3-probe-chromium.txt "Q[1-5] " web-chromium
bash run-probe.sh ev/final3-probe-firefox.txt "Q[1-5] " web-firefox
echo done
