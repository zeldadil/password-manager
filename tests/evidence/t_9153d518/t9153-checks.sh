#!/usr/bin/env bash
# t_9153d518 verification, part 2: the checks and lifecycle commands of setup.md §9.
set -uo pipefail
cd "$(dirname "$0")/pmv-t9153" || exit 2
C="docker compose -p pm-docs -f compose.yaml -f ../pmv-net.override.yaml"
IP=$(hostname -I | awk '{print $1}')
U="https://${IP}:28543"
mask() { sed "s#${IP}#<LAN-IP>#g"; }
echo "== PRELOGIN_FAKE_KEY length (awk): $(awk -F= '/^PRELOGIN_FAKE_KEY=/{print length(substr($0, index($0,"=")+1))}' .env)"
echo "== image ids: own stack vs permanent stack"
for s in api web; do echo "$s own=$(docker inspect pm-docs-$s-1 --format '{{.Image}}' | cut -c1-19) permanent=$(docker inspect password-manager-$s-1 --format '{{.Image}}' | cut -c1-19)"; done
for i in $(seq 1 30); do [ "$(docker inspect pm-docs-web-1 --format '{{.State.Health.Status}}')" = healthy ] && break; sleep 2; done
$C ps --format '{{.Service}} {{.Status}}'
echo "== curl -k $U/health"; curl -sk "$U/health" | mask; echo
echo "== curl without -k (no trust yet)"; curl -s -o /dev/null "$U/health"; echo "curl exit=$?"
echo "== copy the root certificate"
rm -f ../caddy-root.crt
$C cp web:/data/caddy/pki/authorities/local/root.crt ../caddy-root.crt; echo "cp exit=$?"
openssl x509 -in ../caddy-root.crt -noout -subject -issuer -enddate
openssl x509 -in ../caddy-root.crt -noout -fingerprint -sha256 | sed 's/=.*/=<64 hex pairs>/'
echo "== curl --cacert root.crt $U/health"; curl -s --cacert ../caddy-root.crt "$U/health" | mask; echo " exit=$?"
echo "== leaf certificate"
echo | openssl s_client -connect "${IP}:28543" 2>/dev/null | openssl x509 -noout -subject -issuer -ext subjectAltName -dates | mask
echo "== /login headers"; curl -s --cacert ../caddy-root.crt -o /dev/null -D - "$U/login" | tr -d '\r' | grep -iE '^(HTTP|content-security-policy|strict-transport|x-content-type|referrer-policy|server)' | cut -c1-80
echo "== title"; curl -s --cacert ../caddy-root.crt "$U/" | grep -o '<title>[^<]*</title>'
echo "== /openapi.json through Caddy"; curl -s --cacert ../caddy-root.crt -o /dev/null -w '%{http_code}\n' "$U/openapi.json"
echo "== plain http on the port"; curl -s -m 5 -o /dev/null -w '%{http_code}\n' "http://${IP}:28543/"; echo "exit=$?"
echo "== https://localhost:28543 (SNI localhost)"; curl -sk -m 5 -o /dev/null -w '%{http_code}\n' https://localhost:28543/health; echo "exit=$?"
echo "== https://127.0.0.1:28543 (IP, no SNI)"; curl -sk -m 5 -o /dev/null -w '%{http_code}\n' https://127.0.0.1:28543/health; echo "exit=$?"
echo "== api ports"; docker inspect pm-docs-api-1 --format '{{json .HostConfig.PortBindings}}'
echo "== logs api (last 3)"; $C logs --no-color api | tail -n 3 | mask
echo "== down (keeps volumes)"; $C down >/dev/null 2>&1; echo "down exit=$?"; docker volume ls --format '{{.Name}}' | grep '^pm-docs_'
echo "== up again (no build)"; $C up -d > /dev/null 2>&1; echo "up exit=$?"
for i in $(seq 1 30); do [ "$(docker inspect pm-docs-web-1 --format '{{.State.Health.Status}}')" = healthy ] && break; sleep 2; done
echo "same CA after down/up: $(curl -s --cacert ../caddy-root.crt -o /dev/null -w '%{http_code}' "$U/health")"
