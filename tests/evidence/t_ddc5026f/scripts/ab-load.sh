#!/usr/bin/env bash
# Interleaved A/B under fsync load: this branch, then master, 3 times each, so
# load drift hits both alike. MASTER is a `git worktree add` of origin/master
# OUTSIDE this checkout, with its own `pnpm install --offline` (a worktree
# nested inside the repo resolves the vitest setupFiles against the outer repo).
# Usage (repo root): bash tests/evidence/t_ddc5026f/scripts/ab-load.sh /abs/MASTER
set -u
M="$1"
R="$(pwd)"; E="$R/tests/evidence/t_ddc5026f"; S="$E/scripts/web-runs.sh"
for i in 1 2 3; do
  bash "$S" "branch-load-$i" 1 "$R" "$E/data" load
  bash "$S" "master-load-$i" 1 "$M" "$E/data" load
done
