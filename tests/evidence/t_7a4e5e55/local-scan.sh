#!/usr/bin/env bash
# t_7a4e5e55 — local reproduction of the weekly all-refs scan, before/after the G9 entries.
# Usage: bash tests/evidence/t_7a4e5e55/local-scan.sh <gitleaks-8.24.3-binary> <abs-out-dir>
# Runs the same git-log scope gitleaks-action v2 uses on schedule/workflow_dispatch
# (no --log-opts => `git log -p -U0 --full-history --all`), values redacted.
# gitleaks always loads the .gitleaksignore of the scanned directory, so BEFORE
# runs inside a temporary worktree of origin/master (same refs, master's baseline).
set -uo pipefail
gl="$1"; out="$2"
mkdir -p "$out"
{
  echo "gitleaks $("$gl" version)"
  echo "branch HEAD : $(git rev-parse HEAD)"
  echo "origin/master: $(git rev-parse origin/master)"
  echo "refs (remotes+tags): $(git for-each-ref refs/remotes refs/tags | wc -l)"
  echo "commits all refs: $(git rev-list --count --all)   on master: $(git rev-list --count origin/master)"
} > "$out/scope.txt"

wt="${TMPDIR:-/tmp}/t7a-master-wt-$$"
git worktree add -q --detach "$wt" origin/master
( cd "$wt" && "$gl" git . --log-opts="--full-history --all" --redact \
    -r "$out/before.json" -f json > "$out/before-log.txt" 2>&1; echo "exit=$?" >> "$out/before-log.txt" )
git worktree remove --force "$wt"

"$gl" git . --log-opts="--full-history --all" --redact > "$out/after-log.txt" 2>&1
echo "exit=$?" >> "$out/after-log.txt"
