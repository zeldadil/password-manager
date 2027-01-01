#!/usr/bin/env bash
# t_148caf70 AC3: classify the age secret-key PREFIX hits that qa-cycle.sh found
# in the api and backup images. Exports each image's filesystem (docker create +
# docker export), lists every file holding the prefix, and counts FULL-SHAPE
# private keys (prefix AGE-SECRET-KEY-1 + 58 bech32 characters) anywhere in it.
# Positive control: the same full-shape count on a freshly generated throw-away
# key must be 1. Also: does the repo's .gitleaks.toml flag a real age key, and
# does gitleaks' DEFAULT config?
# Usage: bash classify-image-hits.sh <commit-export dir> <absolute output file>
set -uo pipefail
DIR=${1:?export dir}
OUT=${2:?output}
W=$(mktemp -d)
trap 'rm -rf "$W"' EXIT
exec >"$OUT" 2>&1
PFX='AGE-SECRET-KEY-'
FULL='AGE-SECRET-KEY-1[02-9ACDEFGHJKLMNPQRSTUVWXYZ]{58}'
docker run --rm --network none --entrypoint age-keygen pm-qa148-backup:local 2>/dev/null | grep '^AGE-SECRET-KEY-1' >"$W/ctl.txt"
echo "positive control: full-shape matches in a fresh throw-away key = $(grep -c -a -E "$FULL" "$W/ctl.txt")"
for im in pm-qa148-api:local pm-qa148-backup:local; do
	echo "== ${im} ($(docker image inspect --format '{{.Id}}' "$im"))"
	c=$(docker create "$im")
	mkdir -p "$W/fs"
	docker export "$c" | tar -x -C "$W/fs" 2>/dev/null
	docker rm "$c" >/dev/null
	echo "files: $(find "$W/fs" -type f | wc -l)"
	echo "files holding the prefix:"
	grep -r -l -a -F -- "$PFX" "$W/fs" 2>/dev/null | sed "s#^$W/fs##" | sort | sed 's/^/    /'
	echo "prefix contexts in text files (first 3 per file):"
	while IFS= read -r f; do
		if file -b --mime "$f" | grep -q '^text/'; then
			grep -n -a -F -- "$PFX" "$f" | head -n 3 | cut -c1-160 | sed "s#^#    ${f#"$W"/fs}:#"
		else
			echo "    ${f#"$W"/fs}: binary ($(file -b "$f" | cut -c1-60)); strings: $(strings -a "$f" | grep -o -F -- "$PFX" | wc -l) literal(s) of the prefix"
		fi
	done < <(grep -r -l -a -F -- "$PFX" "$W/fs" 2>/dev/null)
	echo "FULL-SHAPE private keys in the whole filesystem: $(grep -r -o -a -h -E -- "$FULL" "$W/fs" 2>/dev/null | wc -l)"
	rm -rf "$W/fs"
done
echo "== gitleaks on a directory holding only a throw-away age key"
mkdir -p "$W/gl"
cp "$W/ctl.txt" "$W/gl/id.txt"
gitleaks version
gitleaks detect --no-git --source "$W/gl" -c "$DIR/.gitleaks.toml" --redact --no-banner --report-format json --report-path "$W/r1.json" >/dev/null 2>&1
echo "repo config ($(sha256sum "$DIR/.gitleaks.toml" | awk '{print $1}')): findings $(jq length "$W/r1.json") rules [$(jq -r '[.[].RuleID]|unique|join(",")' "$W/r1.json")]"
grep -c '^\[extend\]' "$DIR/.gitleaks.toml" | sed 's/^/    [extend] sections in the repo config: /'
grep -c '^id = ' "$DIR/.gitleaks.toml" | sed 's/^/    rules in the repo config: /'
gitleaks detect --no-git --source "$W/gl" --redact --no-banner --report-format json --report-path "$W/r2.json" >/dev/null 2>&1
echo "gitleaks DEFAULT config: findings $(jq length "$W/r2.json") rules [$(jq -r '[.[].RuleID]|unique|join(",")' "$W/r2.json")]"
