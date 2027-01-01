#!/usr/bin/env bash
# Probe (t_de894940): the four old web-tls-modes checks
#   printf '%s' "$out" | grep -q 'startup refused'                          (line 18)
#   printf '%s\n' "$h" | grep -qi '^strict-transport-security: max-age=31536000$' (44)
#   printf '%s\n' "$h" | grep -qi '^content-security-policy:'              (45)
#   printf '%s\n' "$h" | grep -qi '^strict-transport-security:' && fail || pass (56, negative)
# against their here-string rewrite (grep -q PAT <<<"$var"), under
# `set -uo pipefail` as in the script. The block is padded to PAD bytes AFTER
# the matching lines, so the producer is still writing when grep -q has
# already matched and exited. Derived from tests/evidence/t_db0a193d/.
#
# Usage: pipefail-probe.sh [PAD_BYTES=70000] [RUNS=3000]
# Counts, per check:
#   false_fail — positive check (line present) reported as absent
#   false_pass — negative check (HSTS present) reported as absent,
#                i.e. the `&& fail || pass` form prints PASS
set -uo pipefail
PAD=${1:-70000}
RUNS=${2:-3000}
h=$(printf 'HTTP/2 200\r\nalt-svc: h3=":443"; ma=2592000\r\ncontent-security-policy: default-src %s\r\ncontent-type: text/html; charset=utf-8\r\nreferrer-policy: no-referrer\r\nstrict-transport-security: max-age=31536000\r\nx-content-type-options: nosniff\r\ncontent-length: 1234\r\n\r\n' "$(head -c 600 /dev/zero | tr '\0' x)" | tr -d '\r')
pad=$(head -c "$PAD" /dev/zero | tr '\0' y)
h="$h
$pad"
out="[web] startup refused: PM_SITE_ADDRESS is not set
$pad"

o18=0 o44=0 o45=0 o56=0 n18=0 n44=0 n45=0 n56=0 n=0
while [ "$n" -lt "$RUNS" ]; do
	n=$((n + 1))
	# old lines (master web-tls-modes.sh)
	printf '%s' "$out" | grep -q 'startup refused' || o18=$((o18 + 1))
	printf '%s\n' "$h" | grep -qi '^strict-transport-security: max-age=31536000$' || o44=$((o44 + 1))
	printf '%s\n' "$h" | grep -qi '^content-security-policy:' || o45=$((o45 + 1))
	printf '%s\n' "$h" | grep -qi '^strict-transport-security:' || o56=$((o56 + 1))
	# new lines (this branch)
	grep -q 'startup refused' <<<"$out" || n18=$((n18 + 1))
	grep -qi '^strict-transport-security: max-age=31536000$' <<<"$h" || n44=$((n44 + 1))
	grep -qi '^content-security-policy:' <<<"$h" || n45=$((n45 + 1))
	grep -qi '^strict-transport-security:' <<<"$h" || n56=$((n56 + 1))
done
echo "bash=${BASH_VERSION} header_bytes=${#h} refusal_bytes=${#out} runs=${n}"
echo "old printf|grep -q : L18 false_fail=${o18} L44 false_fail=${o44} L45 false_fail=${o45} L56 false_pass=${o56}"
echo "new grep -q <<<    : L18 false_fail=${n18} L44 false_fail=${n44} L45 false_fail=${n45} L56 false_pass=${n56}"
# Sanity: the new patterns still report ABSENT when the line really is absent.
h_missing=$(grep -vi -e '^strict-transport-security:' -e '^content-security-policy:' <<<"$h")
sane=1
grep -qi '^strict-transport-security:' <<<"$h_missing" && sane=0
grep -qi '^content-security-policy:' <<<"$h_missing" && sane=0
grep -q 'startup refused' <<<"$pad" && sane=0
if [ "$sane" = 1 ]; then
	echo "sanity: new patterns report absent on blocks without HSTS / CSP / 'startup refused'"
else
	echo "sanity: FAIL (new pattern matched a block without the line)"; exit 1
fi
[ "$((n18 + n44 + n45 + n56))" = 0 ]
