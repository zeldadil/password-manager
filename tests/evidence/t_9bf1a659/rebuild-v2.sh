#!/usr/bin/env bash
# QA t_9bf1a659: rebuild the evidence on a fresh branch (v2) after the trufflehog URI false positive in 40babe4.
set -eu
W="$(cd "$(dirname "$0")" && pwd)"
cd "$W/repo"
git fetch -q origin master
git worktree add -q "$W/evwt2" -b qa/t_9bf1a659-import-security-v2 origin/master
D="$W/evwt2/tests/evidence/t_9bf1a659"
mkdir -p "$(dirname "$D")"
cp -r "$W/evwt/tests/evidence/t_9bf1a659" "$D"
cp "$W/retainers.mjs" "$D/retainers.mjs"
sed 's/\x1b\[[0-9;]*m//g' "$W/ev/retainers-report.txt" > "$D/transcripts/retainers-report.txt"
cp "$W/rebuild-v2.sh" "$D/"
echo "uri-with-credentials shapes left: $(grep -rnE '[a-z]+://[^/[:space:]:@]+:[^/[:space:]@]+@' "$D" | wc -l)"
cd "$W/evwt2"
trufflehog filesystem tests/evidence/t_9bf1a659 --no-update --results=verified,unknown --json 2>/dev/null | jq -c 'select(.DetectorName) | {DetectorName, file: .SourceMetadata.Data.Filesystem.file, line: .SourceMetadata.Data.Filesystem.line}' | head
echo "trufflehog filesystem done"
