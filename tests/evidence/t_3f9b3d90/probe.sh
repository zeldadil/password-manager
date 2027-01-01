#!/usr/bin/env bash
# qa independent probe of the §9.10 / README claims (PR #282), run on master+PR merge.
set -u
cd /home/sap/.hermes/profiles/qa/cache/scratch/rv282/repo/apps/services/api || exit 1
export DATABASE_URL=./qa.db HOST=127.0.0.1
PORT=3963
U="http://127.0.0.1:$PORT"
OUT=/home/sap/.hermes/profiles/qa/cache/scratch/rv282/api.out
JWT=$(openssl rand -hex 32); PFK=$(openssl rand -base64 32)
PROD="NODE_ENV=production JWT_SECRET=$JWT PRELOGIN_FAKE_KEY=$PFK"
start() { setsid env "$@" PORT=$PORT npx tsx src/index.ts >"$OUT" 2>&1 & PID=$!
  for i in $(seq 1 60); do curl -s "$U/health" >/dev/null && return 0; kill -0 $PID 2>/dev/null || return 1; sleep 0.25; done; return 1; }
stop() { kill -- -$PID 2>/dev/null; wait $PID 2>/dev/null
  for i in $(seq 1 30); do curl -s "$U/health" >/dev/null || return 0; sleep 0.2; done; echo "STOP FAILED"; exit 1; }
reg() { curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' "$@" -d '{}' "$U/auth/register"; }
body() { printf '{"email":"%s","username":"%s","kdfParams":{"algorithm":"argon2id","memory":65536,"iterations":3,"parallelism":4,"hashLength":32},"salt":"%s","verifierSecret":"%s","authProof":"%s","vaultKeyEncrypted":"%s","vaultKeyIv":"%s","vaultKeyTag":"%s"}' \
  "$1" "$2" "$(openssl rand -base64 16)" "$(openssl rand -base64 32)" "$(openssl rand -base64 32)" "$(openssl rand -base64 32)" "$(openssl rand -base64 12)" "$(openssl rand -base64 16)"; }
leak() { if grep -qF -- "$JWT" "$OUT" || grep -qF -- "$PFK" "$OUT"; then echo "LEAK OF A GENERATED SECRET"; fi; }
R=$(openssl rand -hex 4)

echo "=== A. refused values (exit code + message; value never printed)"
for envn in development production test; do
  for v in flase yes 1 0 no off 'true,false'; do
    if [ $envn = production ]; then E="$PROD"; else E="NODE_ENV=$envn"; fi
    timeout 12 env $E REGISTRATION_ENABLED="$v" PORT=$PORT npx tsx src/index.ts >"$OUT" 2>&1; rc=$?
    msg=$(grep -o 'startup refused: REGISTRATION_ENABLED[^"]*' "$OUT" | head -1)
    echoed=no; grep -qF -- "=$v" "$OUT" && echoed=yes
    echo "env=$envn value=<$v> rc=$rc value-echoed=$echoed :: $msg"; leak
  done
done

echo "=== B. accepted spellings (register {} -> 400 open / 403 closed)"
for v in UNSET "" true TRUE " True " false FALSE " false "; do
  if [ "$v" = UNSET ]; then start NODE_ENV=development; else start NODE_ENV=development REGISTRATION_ENABLED="$v"; fi; ok=$?
  echo "value=<$v> started=$ok register{}=$(reg)"; stop
done

echo "=== C. closed, production: body, malformed JSON, 25 requests, log line"
start $PROD REGISTRATION_ENABLED=false
curl -s -D /dev/stderr -o ../../../../c403.json -X POST -H 'content-type: application/json' -d '{}' "$U/auth/register" 2>../../../../c403.hdr
grep -i '^retry-after' ../../../../c403.hdr || echo "no retry-after header (ok)"
sed -E 's/"id":"[^"]*"/"id":"…"/; s/"servertime":"[^"]*"/"servertime":"…"/' ../../../../c403.json; echo
echo "malformed JSON: $(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -d '{bad' "$U/auth/register")"
echo "valid body: $(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -d "$(body closed-$R@example.test closed$R)" "$U/auth/register")"
s=""; for i in $(seq 1 25); do s="$s $(reg)"; done; echo "25 requests:$s"
stop
echo "log lines for /auth/register:"; grep '"route":"/auth/register"' "$OUT" | head -1 | sed -E 's/"time":[0-9]+/"time":T/; s/"pid":[0-9]+/"pid":P/; s/"hostname":"[^"]*"/"hostname":H/'
echo "count of 403 log lines: $(grep -c '"msg":"Registration is disabled"' "$OUT")"
leak

echo "=== D. open: 201, 409 email, 409 username, limit counts all outcomes, Retry-After"
start NODE_ENV=development
c1=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -d "$(body bob-$R@example.test bob$R)" "$U/auth/register")
c2=$(curl -s -o ../../../../d409a.json -w '%{http_code}' -X POST -H 'content-type: application/json' -d "$(body bob-$R@example.test other$R)" "$U/auth/register")
c3=$(curl -s -o ../../../../d409b.json -w '%{http_code}' -X POST -H 'content-type: application/json' -d "$(body carol-$R@example.test bob$R)" "$U/auth/register")
echo "201? $c1 | dup email $c2 $(cat ../../../../d409a.json) | dup username $c3 $(cat ../../../../d409b.json)"
s=""; for i in $(seq 4 20); do s="$s $(reg)"; done; echo "requests 4..20:$s"
curl -s -D ../../../../d429.hdr -o ../../../../d429.json -X POST -H 'content-type: application/json' -d '{}' "$U/auth/register" >/dev/null
echo "21st: $(head -1 ../../../../d429.hdr | tr -d '\r') $(grep -i '^retry-after' ../../../../d429.hdr | tr -d '\r')"
sed -E 's/"id":"[^"]*"/"id":"…"/; s/"servertime":"[^"]*"/"servertime":"…"/' ../../../../d429.json; echo
sleep 6
echo "22nd after 6 s: $(curl -s -D - -o /dev/null -X POST -H 'content-type: application/json' -d '{}' "$U/auth/register" | grep -i '^retry-after' | tr -d '\r')"
echo "valid new account while limited: $(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -d "$(body dave-$R@example.test dave$R)" "$U/auth/register")"
echo "prelogin same IP after register limit: $(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -d '{"identifier":"alice@example.test"}' "$U/auth/prelogin")"
stop

echo "=== E. reverse: 20 prelogins spend nothing of register"
start NODE_ENV=development
s=""; for i in $(seq 1 21); do s="$s $(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -d '{"identifier":"alice@example.test"}' "$U/auth/prelogin")"; done
echo "21 prelogins:$s"; echo "register after: $(reg)"
stop

echo "=== F. TRUST_PROXY=127.0.0.1: XFF client keys (IPv4, mapped, IPv6 /64)"
start NODE_ENV=development TRUST_PROXY=127.0.0.1
s=""; for i in $(seq 1 20); do s="$s $(reg -H 'x-forwarded-for: 198.51.100.7')"; done; echo "20x 198.51.100.7:$s"
echo "21st 198.51.100.7: $(reg -H 'x-forwarded-for: 198.51.100.7')"
echo "::ffff:198.51.100.7: $(reg -H 'x-forwarded-for: ::ffff:198.51.100.7')"
echo "198.51.100.8: $(reg -H 'x-forwarded-for: 198.51.100.8')"
echo "spoofed left entry 203.0.113.9, 198.51.100.7: $(reg -H 'x-forwarded-for: 203.0.113.9, 198.51.100.7')"
s=""; for i in $(seq 1 20); do s="$s $(reg -H "x-forwarded-for: 2001:db8:1:2::$i")"; done; echo "20x 2001:db8:1:2::<i>:$s"
echo "2001:db8:1:2:ffff::1 (same /64): $(reg -H 'x-forwarded-for: 2001:db8:1:2:ffff::1')"
echo "2001:db8:1:3::1 (other /64): $(reg -H 'x-forwarded-for: 2001:db8:1:3::1')"
stop

echo "=== G. production TRUST_PROXY warning text"
start $PROD
stop; grep -o '"msg":"TRUST_PROXY[^"]*"' "$OUT"; leak
echo "=== done"
