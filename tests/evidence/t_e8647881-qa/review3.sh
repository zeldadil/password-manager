#!/usr/bin/env bash
set -uo pipefail
D=/home/sap/.hermes/profiles/qa/cache/scratch/rv301
T="$D/p2-gsSAU0"; M="$T/mirror.git"; G24="$D/gl8243/gitleaks"
head -12 "$D/review2-out.txt"
echo "== fingerprint sets, baseline applied: branch vs master"
for c in branch master; do grep -o '"Fingerprint": *"[^"]*"' "$T/fh-$c.json" | sort > "$T/fp-$c.txt"; done
echo "identical: $(cmp -s "$T/fp-branch.txt" "$T/fp-master.txt" && echo yes || echo NO) · count $(wc -l < "$T/fp-branch.txt")"
echo "== raw (no baseline) fingerprint sets identical: $(diff <(grep -o '"Fingerprint": *"[^"]*"' "$T/raw-branch.json" | sort) <(grep -o '"Fingerprint": *"[^"]*"' "$T/raw-master.json" | sort) > /dev/null && echo yes || echo NO)"
echo "== the 36 baselined-scan findings: which refs hold their commits?"
grep -o '"Commit": *"[^"]*"' "$T/fh-branch.json" | sed 's/.*: *"//; s/"//' | sort -u > "$T/c36.txt"
echo "distinct commits: $(wc -l < "$T/c36.txt")"
nb=0; np=0
while read -r c; do
  if [ -n "$(git -C "$M" for-each-ref --contains "$c" refs/heads refs/tags | head -1)" ]; then nb=$((nb+1)); else np=$((np+1)); fi
done < "$T/c36.txt"
echo "commits reachable from a branch/tag: $nb · only from refs/pull/*: $np"
echo "rules: $(grep -o '"RuleID": *"[^"]*"' "$T/fh-branch.json" | sed 's/.*: *//' | sort | uniq -c | tr -s ' ' | tr '\n' ';')"
echo "== weekly-workflow scope (branches + tags only, as actions/checkout fetch-depth 0), branch config + baseline"
git clone -q --no-hardlinks "$M" "$T/bt.git" --bare 2>/dev/null || true
git -C "$T/bt.git" for-each-ref --format='%(refname)' refs/pull | while read -r r; do git -C "$T/bt.git" update-ref -d "$r"; done
echo "refs: $(git -C "$T/bt.git" for-each-ref | wc -l) · commits all refs: $(git -C "$T/bt.git" rev-list --count --all) · PR head present: $(git -C "$T/bt.git" cat-file -t 9047d3e566cc26ee0e057d29132e57e06201163d 2>&1)"
git -C "$T/bt.git" fetch -q "$M" "refs/pull/301/head:refs/heads/pr301-head"
echo "after adding PR head as branch: commits $(git -C "$T/bt.git" rev-list --count --all)"
for c in branch master; do
  ( cd "$T/wt" && "$G24" git "$T/bt.git" -c "$T/$c.toml" --gitleaks-ignore-path "$T/wt/.gitleaksignore" --log-opts="--full-history --all" --redact --no-banner -f json -r "$T/bt-$c.json" > "$T/bt-$c.log" 2>&1; echo "$c config + baseline: exit $? · $(grep -E 'commits scanned|leaks' "$T/bt-$c.log" | sed -E 's/^[0-9:APM]+ //' | tr '\n' ' ')" )
done
gh pr checks 301 2>&1 | grep -i e2e
gh run list --repo zeldadil/password-manager --branch backend/t_e8647881-age-secret-key --limit 5 --json databaseId,headSha,status,conclusion,event,createdAt --jq '.[] | "\(.databaseId) \(.headSha[0:7]) \(.event) \(.status) \(.conclusion) \(.createdAt)"'
