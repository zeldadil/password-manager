#!/usr/bin/env bash
# QA (t_db0a193d, round 1): execute the REAL header-check lines of
# deploy/smoke/compose-smoke.sh (extracted from a given git revision, not
# retyped) under `set -euo pipefail` with stub pass/fail, on header blocks
# padded to PAD bytes, and count outcomes.
#   usage: line-harness.sh <repo> <rev> <PAD> <RUNS>
# For each check line the harness runs:
#   A) block where the healthy state holds (positives present, negatives absent)
#      -> expected PASS
#   B) block where the check's condition is broken (positive header removed /
#      negative header added) -> expected FAIL
# and reports wrong outcomes per line.
set -euo pipefail
REPO=$1 REV=$2 PAD=$3 RUNS=$4
src=$(git -C "$REPO" show "$REV:deploy/smoke/compose-smoke.sh")
# the 5 per-path checks + the /health Via/Server check (old or new form)
mapfile -t lines < <(grep -E "grep -qiE? '\^(x-content-type-options|referrer-policy|server|via|strict-transport-security|\(via\|server\))" <<<"$src")
echo "rev=$REV lines=${#lines[@]} pad=$PAD runs=$RUNS bash=$BASH_VERSION"
[ "${#lines[@]}" = 6 ] || { echo "HARNESS ERROR: expected 6 lines"; exit 2; }
pad=$(head -c "$PAD" /dev/zero | tr '\0' y)
good="HTTP/2 200
content-security-policy: default-src 'self'
content-type: text/html; charset=utf-8
referrer-policy: no-referrer
x-content-type-options: nosniff
content-length: 1234"
path=/vault
R=""
pass() { R=PASS; }
fail() { R=FAIL; }
total_wrong=0
for i in "${!lines[@]}"; do
	line="${lines[$i]}"
	line="${line#"${line%%[![:space:]]*}"}"
	case "$line" in
	*x-content-type-options*) bad=$(grep -vi '^x-content-type-options' <<<"$good") ;;
	*referrer-policy*) bad=$(grep -vi '^referrer-policy' <<<"$good") ;;
	*"(via|server)"*) bad="$good
via: 1.1 Caddy" ;;
	*server:*) bad="$good
server: Caddy" ;;
	*via:*) bad="$good
via: 1.1 Caddy" ;;
	*strict-transport*) bad="$good
strict-transport-security: max-age=31536000" ;;
	esac
	# put the decisive line first so grep -q matches early, then the padding
	hA="$good
$pad"
	hB="$bad
$pad"
	# for negatives the decisive line is the appended one: move it to the top
	case "$line" in *"&& fail"*) hB="$(tail -n 1 <<<"$bad")
$good
$pad" ;; esac
	wrongA=0 wrongB=0 n=0
	while [ "$n" -lt "$RUNS" ]; do
		n=$((n + 1))
		h=$hA; R=; eval "$line"; [ "$R" = PASS ] || wrongA=$((wrongA + 1))
		h=$hB; R=; eval "$line"; [ "$R" = FAIL ] || wrongB=$((wrongB + 1))
	done
	total_wrong=$((total_wrong + wrongA + wrongB))
	printf 'line%d healthy->notPASS=%d broken->notFAIL=%d  | %s\n' "$i" "$wrongA" "$wrongB" "${line:0:70}"
done
echo "total_wrong=$total_wrong"
