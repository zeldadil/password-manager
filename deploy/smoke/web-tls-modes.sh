#!/usr/bin/env bash
# Entry-point and TLS-mode checks of the web image (ADR-012 §2/§3, t_d91d323b).
# Runs the web image alone (no api): only TLS, headers and refusals are tested.
# The operator certificate is a throw-away self-signed one generated here.
set -uo pipefail
IMG=${1:-password-manager-web:local}
PORT=${PM_TLSCHECK_PORT:-18444}
W=$(mktemp -d)
FAILS=0
pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; FAILS=$((FAILS + 1)); }
cleanup() { docker container rm -f -v pm-tlscheck >/dev/null 2>&1; rm -f "$W"/*; rmdir "$W"; }
trap cleanup EXIT

# Pattern checks grep a here-string (`grep -q PAT <<<"$var"`), never a
# producer piped into grep -q: grep -q exits on its first match, the producer
# can then die of SIGPIPE, and under pipefail the pipeline returns 141 — a
# false FAIL on a positive check, a false PASS on a negative one (t_de894940).
refusal() { # $1 label, rest = docker run -e args
	label=$1; shift
	out=$(docker run --rm "$@" "$IMG" 2>&1); code=$?
	if [ $code -ne 0 ] && grep -q 'startup refused' <<<"$out"; then
		pass "$label → exit $code: $(grep 'startup refused' <<<"$out")"
	else
		fail "$label → exit $code: $out"
	fi
}
refusal "PM_SITE_ADDRESS unset"
refusal "PM_SITE_ADDRESS http://" -e PM_SITE_ADDRESS=http://192.0.2.10:8443
refusal "PM_SITE_ADDRESS with a brace" -e 'PM_SITE_ADDRESS=https://{$HOME}:8443'
refusal "only PM_TLS_CERT" -e PM_SITE_ADDRESS=https://192.0.2.10:8443 -e PM_TLS_CERT=/certs/c.pem
refusal "cert files missing" -e PM_SITE_ADDRESS=https://192.0.2.10:8443 -e PM_TLS_CERT=/certs/c.pem -e PM_TLS_KEY=/certs/k.pem

# Operator certificate mode: HSTS present, served certificate is the operator's.
IP=$(hostname -I | awk '{print $1}')
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 1 \
	-subj "/CN=pm-tlscheck" -addext "subjectAltName=IP:${IP}" \
	-keyout "$W/k.pem" -out "$W/c.pem" >/dev/null 2>&1
chmod 644 "$W/k.pem" "$W/c.pem"
chmod 755 "$W" # the web container runs as uid 10001 and must read the mount
docker run -d --name pm-tlscheck -p "${PORT}:443" -v "$W:/certs:ro" \
	-e PM_SITE_ADDRESS="https://${IP}:${PORT}" -e PM_TLS_CERT=/certs/c.pem -e PM_TLS_KEY=/certs/k.pem \
	"$IMG" >/dev/null
sleep 4
docker logs pm-tlscheck 2>&1 | grep '^\[web\]'
h=$(curl -s --cacert "$W/c.pem" -o /dev/null -D - "https://${IP}:${PORT}/login" | tr -d '\r')
printf '%s\n' "$h" | head -1
grep -qi '^strict-transport-security: max-age=31536000$' <<<"$h" && pass "operator mode: HSTS max-age=31536000 (no preload)" || fail "operator mode: HSTS missing"
grep -qi '^content-security-policy:' <<<"$h" && pass "operator mode: CSP present" || fail "operator mode: CSP missing"
issuer=$(echo | openssl s_client -connect "${IP}:${PORT}" 2>/dev/null | openssl x509 -noout -subject 2>/dev/null)
case "$issuer" in *pm-tlscheck*) pass "operator mode: served certificate ${issuer}" ;; *) fail "operator mode: served certificate '${issuer}'" ;; esac
docker container rm -f -v pm-tlscheck >/dev/null

# Internal mode, standalone: TLS handshake without SNI works (default_sni), no HSTS.
docker run -d --name pm-tlscheck -p "${PORT}:443" -e PM_SITE_ADDRESS="https://${IP}:${PORT}" "$IMG" >/dev/null
sleep 4
subj=$(echo | openssl s_client -noservername -connect "${IP}:${PORT}" 2>/dev/null | openssl x509 -noout -issuer 2>/dev/null)
case "$subj" in *Caddy*) pass "internal mode: handshake without SNI OK (${subj})" ;; *) fail "internal mode: no certificate without SNI ('${subj}')" ;; esac
h=$(curl -sk -o /dev/null -D - "https://${IP}:${PORT}/login" | tr -d '\r')
grep -qi '^strict-transport-security:' <<<"$h" && fail "internal mode: HSTS sent" || pass "internal mode: no HSTS"
docker exec pm-tlscheck sh -c 'find /data -name "*.key" | head -3'
echo "== result: ${FAILS} failure(s)"
[ "$FAILS" = 0 ]
