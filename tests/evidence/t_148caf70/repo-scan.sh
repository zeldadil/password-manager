#!/usr/bin/env bash
# t_148caf70 AC3 (repository side): no age private key anywhere in the
# repository's history, from a FRESH mirror clone (never local refs).
#   1. every blob reachable from every ref (incl. refs/pull/*) searched for the
#      age secret-key prefix; each hit is listed by path/ref and classified;
#   2. gitleaks (repo config .gitleaks.toml, whose default rules include
#      age-secret-key) over the full history of the mirror;
#   3. master: what keeps a key file out of git and out of the image context
#      (.gitignore / .dockerignore lines) and where the docs tell operators to
#      keep it.
# Usage: bash repo-scan.sh <absolute scratch dir> <absolute output file>
set -uo pipefail
S=${1:?scratch dir}
OUT=${2:?output file}
URL=https://github.com/zeldadil/password-manager.git
exec >"$OUT" 2>&1
rm -rf "$S/mirror.git"
git clone -q --mirror "$URL" "$S/mirror.git"
cd "$S/mirror.git"
echo "fresh mirror of ${URL}: $(git for-each-ref | wc -l) refs, master = $(git rev-parse refs/heads/master)"
echo "objects: $(git rev-list --all --objects | wc -l) reachable"
PAT='AGE-SECRET-KEY-1'
echo "== 1. commits that add or remove '${PAT%-1}…' (pickaxe over every ref, refs/pull/* included)"
git log --all --format='%H' -S "$PAT" >"$S/pick.txt"
echo "commits: $(wc -l <"$S/pick.txt")"
while read -r c; do
	echo "commit ${c} ($(git log -1 --format='%cs %s' "$c" | cut -c1-90))"
	git grep -n -F -- "$PAT" "$c" | sed -E 's/(AGE-SECRET-KEY-1)[0-9A-Z]{8,}/\1<redacted>/g; s/^[0-9a-f]{40}://' | head -n 8 | sed 's/^/      /'
done <"$S/pick.txt"
echo "blobs on master with the prefix:"
git grep -c -F -- "$PAT" refs/heads/master || echo "      none"
echo "full-shape age private keys (AGE-SECRET-KEY-1 + 58 bech32 chars) in any of those commits:"
n=0
while read -r c; do
	k=$(git grep -h -o -E 'AGE-SECRET-KEY-1[02-9ACDEFGHJKLMNPQRSTUVWXYZ]{58}' "$c" | wc -l)
	n=$((n + k))
done <"$S/pick.txt"
echo "      ${n}"
echo "== 2. gitleaks, full history of the mirror, repo config"
git show refs/heads/master:.gitleaks.toml >"$S/gitleaks.toml"
grep -c 'age' "$S/gitleaks.toml" | sed 's/^/lines mentioning age in .gitleaks.toml: /'
gitleaks version
gitleaks detect --source . --config "$S/gitleaks.toml" --redact --log-opts="--all" --report-format json --report-path "$S/gl.json" --no-banner 2>&1 | tail -n 3
echo "gitleaks findings by rule:"
jq -r '.[].RuleID' "$S/gl.json" | sort | uniq -c
echo "age-secret-key findings: $(jq '[.[] | select(.RuleID | test("age"; "i"))] | length' "$S/gl.json")"
echo "== 3. master: ignore rules and operator guidance for the private key"
git show refs/heads/master:.gitignore | grep -n -E '\.key|age|backups' || true
git show refs/heads/master:.dockerignore | grep -n -E '\.key|\.age|backups|secret' || true
git grep -n -i -E 'private key|identity' refs/heads/master -- deploy/backup/pm-backup.sh .env.example | head -n 12
