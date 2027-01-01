#!/usr/bin/env bash
# t_369122b2 — regenerate the before/after transcripts. Usage: bash tests/evidence/t_369122b2/reproduce.sh
# Run from the repo root, on the PR branch, with Node 22.
set -u
E=tests/evidence/t_369122b2
BASE=9f7aaa41a04c4bee69650666f731d49b2e51e8bd   # origin/master when the branch was cut
T="${TMPDIR:-/tmp}/t369-master-scanner.mjs"
git show "$BASE:scripts/qa/scan-test-data.mjs" > "$T"
# The master scanner resolves the repo root from the cwd, so it scans this checkout.
# Before: master scanner on master's test tree (a throwaway worktree at BASE).
W="${TMPDIR:-/tmp}/t369-base-wt"
git worktree add -q --detach "$W" "$BASE"
(cd "$W" && node "$T") > "$E/before-master-scanner-on-master.txt" 2>&1
echo "exit $?" >> "$E/before-master-scanner-on-master.txt"
git worktree remove --force "$W"
# After: new scanner on this branch.
node scripts/qa/scan-test-data.mjs > "$E/after-new-scanner-on-branch.txt" 2>&1
echo "exit $?" >> "$E/after-new-scanner-on-branch.txt"
# Self-test.
node scripts/qa/scan-test-data.selftest.mjs > "$E/selftest.txt" 2>&1
echo "exit $?" >> "$E/selftest.txt"
# Files skipped as binary (NUL byte in the first 8 KiB), with their extensions.
git ls-files -z tests ':!tests/evidence' | xargs -0 env LC_ALL=C grep -laP '\x00' 2>/dev/null | sed 's/.*\.//' | sort | uniq -c > "$E/binary-skipped-extensions.txt"
# Non-vacuity A/B (master scanner + 7 mutants vs the self-test).
bash "$E/selftest-ab.sh" "$PWD" "$PWD/$E/selftest-ab.txt"
