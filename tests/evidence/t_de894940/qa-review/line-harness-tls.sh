#!/usr/bin/env bash
# QA (t_de894940, review round 1): execute the REAL check lines of
# deploy/smoke/web-tls-modes.sh, extracted from a git revision (not retyped),
# under the script's own `set -uo pipefail`, with stub pass/fail, on blocks
# padded to PAD bytes AFTER the decisive line. Per check line:
#   A) healthy state  (positive present / negative absent) -> expected PASS
#   B) broken state   (positive removed / negative present) -> expected FAIL
# Reports wrong outcomes per line.
#   usage: line-harness-tls.sh <repo> <rev> <PAD> <RUNS>
set -uo pipefail
REPO=$1 REV=$2 PAD=$3 RUNS=$4
src=$(git -C "$REPO" show "$REV:deploy/smoke/web-tls-modes.sh") || { echo "HARNESS ERROR: git show failed"; exit 2; }
# 3 header checks (L44/L45/L56 on master) + refusal condition (L18 on master)
mapfile -t hl < <(grep -E "grep -qi '\^(strict-transport-security|content-security-policy)" <<<"$src")
mapfile -t rl < <(grep -E "^[[:space:]]*if .*grep -q 'startup refused'" <<<"$src")
echo "rev=$REV ($(git -C "$REPO" rev-parse --short "$REV")) header_lines=${#hl[@]} refusal_lines=${#rl[@]} pad=$PAD runs=$RUNS bash=$BASH_VERSION"
[ "${#hl[@]}" = 3 ] && [ "${#rl[@]}" = 1 ] || { echo "HARNESS ERROR: expected 3 header lines + 1 refusal line"; exit 2; }
pad=$(head -c "$PAD" /dev/zero | tr '\0' y)
R=""
pass() { R=PASS; }
fail() { R=FAIL; }
total=0
hsts='strict-transport-security: max-age=31536000'
csp="content-security-policy: default-src 'self'"
base='HTTP/2 200
content-type: text/html; charset=utf-8
referrer-policy: no-referrer'
for i in "${!hl[@]}"; do
	line="${hl[$i]}"
	line="${line#"${line%%[![:space:]]*}"}"
	case "$line" in
	*"max-age=31536000\$'"*) hA="$hsts
$base
$pad"; hB="$base
$pad" ;;
	*content-security-policy*) hA="$csp
$base
$pad"; hB="$base
$pad" ;;
	*"&& fail"*) hA="$base
$pad"; hB="$hsts
$base
$pad" ;;
	*) echo "HARNESS ERROR: unclassified line: $line"; exit 2 ;;
	esac
	wA=0 wB=0 n=0
	while [ "$n" -lt "$RUNS" ]; do
		n=$((n + 1))
		h=$hA; R=; eval "$line"; [ "$R" = PASS ] || wA=$((wA + 1))
		h=$hB; R=; eval "$line"; [ "$R" = FAIL ] || wB=$((wB + 1))
	done
	total=$((total + wA + wB))
	printf 'hdr%d healthy->notPASS=%d broken->notFAIL=%d | %s\n' "$i" "$wA" "$wB" "${line:0:80}"
done
# refusal: turn "if COND; then" into an evaluable COND
cond="${rl[0]}"
cond="${cond#"${cond%%[![:space:]]*}"}"
cond="${cond#if }"
cond="${cond%; then}"
code=1
oA="[web] startup refused: PM_SITE_ADDRESS must be set
$pad"
oB="[web] startup rejected: PM_SITE_ADDRESS must be set
$pad"
wA=0 wB=0 n=0
while [ "$n" -lt "$RUNS" ]; do
	n=$((n + 1))
	out=$oA; if eval "$cond"; then :; else wA=$((wA + 1)); fi
	out=$oB; if eval "$cond"; then wB=$((wB + 1)); fi
done
total=$((total + wA + wB))
printf 'refusal healthy->notPASS=%d broken->notFAIL=%d | %s\n' "$wA" "$wB" "${cond:0:80}"
echo "total_wrong=$total"
