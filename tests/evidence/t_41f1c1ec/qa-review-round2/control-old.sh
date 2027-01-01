#!/usr/bin/env bash
# Positive control for the TOCTOU probe on THIS host today: same probe, image built from the round-1 head c896ad2.
set -euo pipefail
D=/home/sap/.hermes/profiles/qa/cache/scratch/rv288r2
cd $D/repo
git worktree add -q --detach $D/old c896ad2
cd $D/old
echo "building old from $(git rev-parse HEAD)"
docker build -f apps/services/api/Dockerfile --target backup -t pm-qa-rv288r2-old:probe . > $D/build-old.txt 2>&1
tail -1 $D/build-old.txt
cd $D
sed 's#pm-qa-rv288r2-backup:probe#pm-qa-rv288r2-old:probe#' probe/run.sh > probe/run-old.sh
N=20 bash probe/run-old.sh toctou
git -C $D/repo worktree remove $D/old
