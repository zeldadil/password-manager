#!/usr/bin/env bash
# QA probe for t_cfb6159c / PR #278: run the real API entry point per NODE_ENV and
# compare what it writes with docs/development/setup.md §3 and §9.9.
set -uo pipefail
R=<scratch>
API=$R/clone/apps/services/api
OUT=$R/out
mkdir -p "$OUT"
cd "$API"
JWT="$(openssl rand -hex 32)"
PFK="$(openssl rand -base64 32)"
BEARER="$(openssl rand -hex 24)"
QS="qaquery$(openssl rand -hex 6)"
BODYNEEDLE="qabody$(openssl rand -hex 6)"
export DATABASE_URL=$R/probe.db
NODE_ENV=production JWT_SECRET="$JWT" PRELOGIN_FAKE_KEY="$PFK" npx tsx src/migrate.ts > "$OUT/migrate.txt" 2>&1
echo "migrate rc=$?"

run_case () {
  local name=$1 port=$2; shift 2
  local log=$OUT/$name.txt
  env "$@" PORT=$port HOST=127.0.0.1 DATABASE_URL=$DATABASE_URL npx tsx src/index.ts > "$log" 2>&1 &
  local pid=$!
  for i in $(seq 1 60); do
    curl -s -o /dev/null "http://127.0.0.1:$port/health" && break
    sleep 0.25
  done
  local c1 c2 c3 c4
  c1=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $BEARER" "http://127.0.0.1:$port/api/v1/resources/00000000-0000-4000-8000-0000000000aa?q=$QS")
  c2=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/no-such-path-$QS")
  c3=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/health")
  c4=$(curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d "{\"bogus\":\"$BODYNEEDLE\"}" "http://127.0.0.1:$port/auth/prelogin")
  sleep 0.5
  # tsx runs node as a child: signal the whole process group member that listens
  pkill -TERM -P $pid 2>/dev/null; kill -TERM $pid 2>/dev/null
  wait $pid 2>/dev/null
  echo "== $name: http $c1 $c2 $c3 $c4"
  echo "   json lines: $(grep -c '^{' "$log")  levels: $(grep -o '"level":[0-9]*' "$log" | sort | uniq -c | tr '\n' ' ')"
  echo "   incoming-request lines: $(grep -c 'incoming request' "$log")  request-completed: $(grep -c 'request completed' "$log")"
  echo "   TRUST_PROXY json: $(grep -c '^{.*TRUST_PROXY is not set' "$log")  TRUST_PROXY plain: $(grep -c '^\[api\] warning: TRUST_PROXY' "$log")"
  echo "   PRELOGIN warn json: $(grep -c '^{.*"level":40.*PRELOGIN_FAKE_KEY is not set' "$log")"
  echo "   leaks: bearer=$(grep -cF -- "$BEARER" "$log") qs=$(grep -cF -- "$QS" "$log") body=$(grep -cF -- "$BODYNEEDLE" "$log") jwt=$(grep -cF -- "$JWT" "$log") pfk=$(grep -cF -- "$PFK" "$log") authorization=$(grep -ci 'authorization' "$log") stack=$(grep -c '"stack"' "$log")"
  echo "   error lines (statusCode/method/route):"
  grep '"statusCode"' "$log" | sed -E 's/"time":[0-9]+/"time":T/; s/"pid":[0-9]+/"pid":P/; s/"hostname":"[^"]*"/"hostname":H/' | sed 's/^/     /'
  echo "   plain lines:"; grep -v '^{' "$log" | grep -v '^$' | sed 's/^/     /'
}

run_case prod-noproxy 3391 NODE_ENV=production JWT_SECRET="$JWT" PRELOGIN_FAKE_KEY="$PFK"
run_case prod-proxy 3392 NODE_ENV=production JWT_SECRET="$JWT" PRELOGIN_FAKE_KEY="$PFK" TRUST_PROXY=172.31.250.2
run_case staging 3393 NODE_ENV=staging
run_case development 3394 NODE_ENV=development
run_case unset 3395 -u NODE_ENV
run_case test 3396 NODE_ENV=test
run_case empty 3397 NODE_ENV=
