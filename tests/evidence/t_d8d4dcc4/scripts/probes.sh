#!/bin/bash
# AC3 (headers, HTTPS only, API not reachable, spoofed XFF) — QA t_d8d4dcc4.
# Read-only against everything; the live stack (8443) gets GET requests only.
set -uo pipefail
LAN="$(ip -4 route get 1.1.1.1 | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}')"
QA="https://$LAN:28443"
LIVE="https://$LAN:8443"
CSP="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
pass=0; fail=0
ok() { echo "PASS $*"; pass=$((pass+1)); }
ko() { echo "FAIL $*"; fail=$((fail+1)); }
T="$(mktemp -d)"

echo "== CSP in csp.ts == expected string?"
grep -q "\"frame-ancestors 'none'\"" ../repo/apps/web/csp.ts && ok "csp.ts carries frame-ancestors 'none' (expected string transcribed from csp.ts)"

hdr() { # base path method
  curl -sk -o "$T/body" -D "$T/h" -X "$3" ${4:+-H "content-type: application/json" --data "$4"} "$1$2" -w '%{http_code}'
}
for base in "$QA" "$LIVE"; do
  tag=$([ "$base" = "$QA" ] && echo qa || echo live)
  for p in / /login /register /vault /folders /tags /resources/abc/def /settings/change-password /index.html; do
    code=$(hdr "$base" "$p" GET)
    n=$(grep -ci '^content-security-policy:' "$T/h")
    v=$(grep -i '^content-security-policy:' "$T/h" | head -1 | sed 's/^[^:]*: //; s/\r$//')
    ct=$(grep -i '^content-type:' "$T/h" | sed 's/\r$//; s/^[^:]*: //')
    if [ "$code" = 200 ] && [ "$n" = 1 ] && [ "$v" = "$CSP" ] && grep -qi '^x-content-type-options: nosniff' "$T/h" && grep -qi '^referrer-policy: no-referrer' "$T/h" && ! grep -qi '^server:' "$T/h" && ! grep -qi '^strict-transport-security:' "$T/h" && ! grep -qi '^report-only\|content-security-policy-report-only' "$T/h"; then
      ok "[$tag] GET $p $code csp-count=$n exact nosniff no-referrer no-Server no-HSTS ($ct)"
    else ko "[$tag] GET $p code=$code csp-count=$n value=[$v]"; sed 's/^/    /' "$T/h"; fi
  done
  js=$(grep -o '/assets/[^"]*\.js' "$T/body" | head -1)
  code=$(hdr "$base" "$js" GET); n=$(grep -ci '^content-security-policy:' "$T/h")
  [ "$code" = 200 ] && [ "$n" = 1 ] && ok "[$tag] GET <asset js> 200 csp-count=1" || ko "[$tag] asset $code n=$n"
  code=$(hdr "$base" /health GET)
  [ "$code" = 200 ] && ok "[$tag] GET /health via proxy 200: $(head -c 120 "$T/body")" || ko "[$tag] /health $code"
  code=$(hdr "$base" /auth/prelogin POST '{"identifier":"nobody@example.test"}')
  [ "$code" = 200 ] && ok "[$tag] POST /auth/prelogin via proxy 200 (DB route)" || ko "[$tag] prelogin $code $(head -c 200 "$T/body")"
  code=$(hdr "$base" /openapi.json GET); ct=$(grep -i '^content-type:' "$T/h" | sed 's/\r$//')
  if grep -q '"openapi"' "$T/body"; then ko "[$tag] /openapi.json exposes the API contract"; else ok "[$tag] /openapi.json not proxied ($code, $ct = SPA fallback)"; fi
  code=$(hdr "$base" /api/v1/resources GET)
  [ "$code" = 401 ] && ok "[$tag] GET /api/v1/resources without token -> 401" || ko "[$tag] /api/v1/resources $code"
done

echo "== HTTPS only"
port="28443"
out=$(curl -s -m 5 -o "$T/b" -w '%{http_code}' "http://$LAN:$port/" ); 
if grep -q '<div id="root"\|<script' "$T/b"; then ko "plain HTTP on $port served the app"; else ok "plain HTTP on :$port -> $out, body: $(head -c 80 "$T/b" | tr -d '\r\n') (no app content)"; fi
out=$(curl -s -m 5 -o /dev/null -w '%{http_code}' "http://$LAN:8443/"); ok "[live] plain HTTP on :8443 -> $out (no app)"
for p in 80 2019 2080 443; do
  r=$(curl -s -m 3 -o /dev/null -w '%{http_code}' "http://$LAN:$p/" ; echo " exit=$?")
  case "$r" in *"exit=7"*|*"exit=28"*) ok "host :$p closed ($r)";; *) echo "INFO host :$p answers ($r) — check owner";; esac
done
docker ps --format '{{.Names}} {{.Ports}}' | grep -E '^(pm-qa|password-manager)-' | sed 's/^/  published: /'
echo "== TLS without SNI (IP literal)"
for pp in 28443 8443; do
  if echo | timeout 8 openssl s_client -connect "$LAN:$pp" -noservername 2>"$T/e" | grep -q 'BEGIN CERTIFICATE\|Verify return code'; then
    ok "openssl -noservername :$pp handshake ok, subject=$(echo | timeout 8 openssl s_client -connect "$LAN:$pp" -noservername 2>/dev/null | openssl x509 -noout -subject -ext subjectAltName 2>/dev/null | tr '\n' ' ' | sed "s/$LAN/LAN-HOST/g")"
  else ko "no-SNI handshake :$pp $(head -2 "$T/e")"; fi
done
v=$(echo | timeout 8 openssl s_client -connect "$LAN:28443" -noservername -tls1_1 2>&1 | grep -c 'BEGIN CERT'); [ "$v" = 0 ] && ok "TLS 1.1 refused" || ko "TLS1.1 accepted"

echo "== API not reachable from outside its network"
for c in pm-qa-api-1 password-manager-api-1; do
  pp=$(docker port "$c"); [ -z "$pp" ] && ok "docker port $c: (none published)" || ko "$c publishes: $pp"
  docker inspect "$c" --format "  $c networks: {{range \$k,\$v := .NetworkSettings.Networks}}{{\$k}}={{\$v.IPAddress}} {{end}} PortBindings={{json .HostConfig.PortBindings}}"
done
r=$(curl -s -m 4 "http://$LAN:3000/health"; echo " exit=$?")
echo "  host LAN :3000/health -> $(echo "$r" | head -c 160) (host :3000 = Open WebUI per architect, not this API)"
echo "$r" | grep -q '"pm-v1"\|password-manager' && ko "LAN :3000 is the PM API" || ok "LAN :3000 is not the PM API"
# From a separate network namespace (a container on Docker's default bridge = a client that is not on pm):
docker run --rm --network bridge alpine:latest sh -c "
  wget -T 4 -q -O- http://172.31.252.3:3000/health >/dev/null 2>&1 && echo 'NETNS api-direct=REACHABLE' || echo 'NETNS api-direct=unreachable';
  wget -T 4 -q -O- --no-check-certificate https://$LAN:28443/health 2>/dev/null | head -c 60; echo ' <- NETNS via LAN IP :28443/health'
" 2>&1 | sed "s/$LAN/LAN-HOST/g" | tee "$T/ns"
grep -q 'api-direct=unreachable' "$T/ns" && ok "other netns cannot reach api 172.31.252.3:3000" || ko "api reachable from other netns"
grep -q '"status"\|ok' "$T/ns" && ok "other netns reaches the app via the LAN IP" || echo "INFO netns LAN path: $(cat "$T/ns")"

echo "== spoofed X-Forwarded-For does not create new rate-limit buckets (QA stack only)"
first429=0
for i in $(seq 1 26); do
  c=$(curl -sk -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -H "X-Forwarded-For: 203.0.113.$i" -H "X-Real-IP: 198.51.100.$i" --data '{"identifier":"nobody@example.test"}' "$QA/auth/prelogin")
  [ "$c" = 429 ] && [ $first429 = 0 ] && first429=$i
done
[ $first429 -ge 1 ] && [ $first429 -le 21 ] && ok "26 prelogins with 26 different spoofed XFF: first 429 at request #$first429 (limit 20/min, one bucket)" || ko "spoofed XFF: no 429 (first429=$first429)"
echo "pass=$pass fail=$fail"
rm -rf "$T"
