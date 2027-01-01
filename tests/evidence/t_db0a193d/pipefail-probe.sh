#!/usr/bin/env bash
# Probe (t_db0a193d): the old compose-smoke check pattern
#   printf '%s\n' "$h" | grep -qi PATTERN      (under set -euo pipefail)
# against the new one
#   grep -qi PATTERN <<<"$h"
# on the same header block, padded to PAD bytes AFTER the matching line so the
# producer is still writing when grep -q has already matched and exited.
# Derived from qa's tests/evidence/t_540074a2/qa-review/pipefail-probe.sh.
#
# Usage: pipefail-probe.sh [PAD_BYTES=70000] [RUNS=3000]
# Counts, per pattern:
#   false_fail — positive check (line present) reported as absent
#   false_pass — negative check (`^server:` present) reported as absent,
#                i.e. the `&& fail || pass` form of the smoke would PASS
set -euo pipefail
PAD=${1:-70000}
RUNS=${2:-3000}
h=$(printf 'HTTP/2 200\r\nalt-svc: h3=":443"; ma=2592000\r\ncontent-security-policy: default-src %s\r\ncontent-type: text/html; charset=utf-8\r\netag: "abc"\r\nreferrer-policy: no-referrer\r\nserver: Caddy\r\nx-content-type-options: nosniff\r\ncontent-length: 1234\r\n\r\n' "$(head -c 600 /dev/zero | tr '\0' x)" | tr -d '\r')
pad=$(head -c "$PAD" /dev/zero | tr '\0' y)
h="$h
$pad"

old_ff=0 old_fp=0 new_ff=0 new_fp=0 n=0
while [ "$n" -lt "$RUNS" ]; do
	n=$((n + 1))
	# old pattern (pre-fix compose-smoke.sh)
	if printf '%s\n' "$h" | grep -qi '^referrer-policy: no-referrer$'; then :; else old_ff=$((old_ff + 1)); fi
	if printf '%s\n' "$h" | grep -qi '^server:'; then :; else old_fp=$((old_fp + 1)); fi
	# new pattern (fixed compose-smoke.sh)
	if grep -qi '^referrer-policy: no-referrer$' <<<"$h"; then :; else new_ff=$((new_ff + 1)); fi
	if grep -qi '^server:' <<<"$h"; then :; else new_fp=$((new_fp + 1)); fi
done
echo "bash=${BASH_VERSION} bytes=${#h} runs=${n}"
echo "old printf|grep -q : false_fail=${old_ff} false_pass=${old_fp}"
echo "new grep -q <<<    : false_fail=${new_ff} false_pass=${new_fp}"
# Sanity: the new pattern still reports ABSENT when the line really is absent.
h_missing=$(grep -vi '^referrer-policy:' <<<"$h")
if grep -qi '^referrer-policy: no-referrer$' <<<"$h_missing"; then
	echo "sanity: FAIL (new pattern matched a block without Referrer-Policy)"; exit 1
else
	echo "sanity: new pattern reports absent on a block without Referrer-Policy"
fi
[ "$new_ff" = 0 ] && [ "$new_fp" = 0 ]
