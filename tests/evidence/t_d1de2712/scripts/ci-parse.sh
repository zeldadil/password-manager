#!/usr/bin/env bash
# Parse cached CI integration logs (ANSI stripped): per job, the
# change-password.test.ts file duration and the lockout-test duration when
# vitest printed it (it prints a passing test only when it is slower than 300 ms).
# Usage: ci-parse.sh LOGDIR
set -u
for f in "$1"/*.log; do
  clean=$(sed 's/\x1b\[[0-9;]*m//g' "$f")
  file=$(printf '%s\n' "$clean" | grep -aoE 'tests/auth/change-password\.test\.ts \([^)]*\) [0-9]+ms' | head -1)
  lock=$(printf '%s\n' "$clean" | grep -aE 'wrong change attempts lock the account' | grep -aoE '[0-9]+ms$' | head -1)
  start=$(head -c 40 "$f" | grep -aoE '20[0-9-]+T[0-9:]+' | head -1)
  echo "job=$(basename "$f" .log) start=$start file=[$file] lock=[${lock:-<300ms}]"
done
