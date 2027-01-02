#!/usr/bin/env bash
# t_1bf35d71 — how many existing .gitleaksignore fingerprints point at commits no longer on any branch/tag.
cd "$(dirname "$0")"
R=raw/repo.git
git -C $R rev-list --branches --tags | sort -u > raw/ht.commits
git -C $R rev-list --all | sort -u > raw/all.commits
grep -oE '^[0-9a-f]{40}' raw/gitleaksignore | sort > raw/bl.commits
count() { awk 'NR==FNR{k[$1];next} ($1 in k){n++} END{print n+0}' "$1" raw/bl.commits; }
comm -23 raw/all.commits raw/ht.commits > raw/pullonly.commits
comm -23 <(sort -u raw/bl.commits) raw/all.commits > raw/absent.commits
echo "baseline fingerprints                          : $(wc -l < raw/bl.commits)"
echo "  on a commit reachable from a branch/tag      : $(count raw/ht.commits)"
echo "  on a commit reachable ONLY from refs/pull/*  : $(count raw/pullonly.commits)"
echo "  on a commit absent from the public repo      : $(count raw/absent.commits)"
