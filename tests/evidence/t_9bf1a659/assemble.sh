#!/usr/bin/env bash
# QA t_9bf1a659: assemble tests/evidence/t_9bf1a659 on a branch off origin/master.
set -u
W="$(cd "$(dirname "$0")" && pwd)"
cd "$W/repo"
git worktree add -q "$W/evwt" -b qa/t_9bf1a659-import-security origin/master 2>&1 | tail -2
D="$W/evwt/tests/evidence/t_9bf1a659"
mkdir -p "$D/transcripts" "$D/transcripts/mutants"
cp tests/e2e/web/qa-import-security.spec.ts "$D/qa-import-security.probe.spec.ts"
cp "$W"/run-probe.sh "$W"/static.sh "$W"/lanes.sh "$W"/mutate.mjs "$W"/mutants.sh "$W"/final.sh "$W"/final2.sh "$W"/final3.sh "$W"/spike2.sh "$W"/retainers.mjs "$D/"
for f in static lanes final3-probe-chromium final3-probe-firefox final-probe-chromium final-probe-firefox final-q4-repeat5 final-q4-repeat5-v2 final-pr-import-spec mutants out-q1-chromium-run1 out-q5q3-chromium out-q4-chromium void-run2-q4q2-chromium-probe-bugs void-run3-q4-chromium-probe-window spike-s1 spike-s1-q1-chromium spike-s2 spike-s2-q1-chromium retainers-report retainer-q1-chromium; do
  sed 's/\x1b\[[0-9;]*m//g' "$W/ev/$f.txt" > "$D/transcripts/$f.txt"
done
for f in "$W"/ev/mut-*.txt; do sed 's/\x1b\[[0-9;]*m//g' "$f" > "$D/transcripts/mutants/$(basename "$f")"; done
# strip absolute scratch paths
grep -rl "/home/sap" "$D" | while read -r f; do sed -i 's#/home/sap/.hermes/kanban/workspaces/t_9bf1a659#<ws>#g; s#/home/sap/.hermes/profiles/qa/cache/scratch#<scratch>#g' "$f"; done
echo "remaining /home/sap refs: $(grep -rl '/home/sap' "$D" | wc -l)"
ls -R "$D" | head -60
du -sh "$D"
