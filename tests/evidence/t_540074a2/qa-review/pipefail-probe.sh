#!/usr/bin/env bash
# Probe: does `printf '%s\n' "$h" | grep -qi PATTERN` under pipefail ever report failure while the line is present?
set -euo pipefail
h=$(printf 'HTTP/2 200\r\nalt-svc: h3=":443"; ma=2592000\r\ncontent-security-policy: default-src %s\r\ncontent-type: text/html; charset=utf-8\r\netag: "abc"\r\nreferrer-policy: no-referrer\r\nx-content-type-options: nosniff\r\ncontent-length: 1234\r\n\r\n' "$(head -c 600 /dev/zero | tr '\0' x)" | tr -d '\r')
pad=$(head -c "${1:-0}" /dev/zero | tr '\0' y)
h="$h
$pad"
n=0; bad=0
while [ $n -lt "${2:-2000}" ]; do
	n=$((n + 1))
	if printf '%s\n' "$h" | grep -qi '^referrer-policy: no-referrer$'; then :; else bad=$((bad + 1)); fi
done
echo "bytes=${#h} runs=$n false_fail=$bad"
