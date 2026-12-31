#!/bin/bash
# QA independent smoke of the real entry point, merged tree (origin/master 764642b + PR #245 head 4e93f41).
# Synthetic values generated per run, never printed.
set -u
API=/home/sap/.hermes/profiles/qa/cache/scratch/qa-t44832853/r1/apps/services/api
cd "$API"
D=$(mktemp -d)
KEY=$(openssl rand -base64 32)
SIG="synthetic-$(openssl rand -hex 16)"
common=(NODE_ENV=production PORT=38891 HOST=127.0.0.1 DATABASE_URL="$D/s.db" PRELOGIN_FAKE_KEY="$KEY" TRUST_PROXY=203.0.113.10)

probe() { # label, then env args
  local label=$1; shift
  echo "## $label"
  env "$@" timeout 8 npx tsx src/index.ts > "$D/out.txt" 2>&1 &
  local pid=$!
  sleep 5
  local health; health=$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 http://127.0.0.1:38891/health)
  wait $pid; local rc=$?
  cat "$D/out.txt" >> "$D/all.txt"
  grep -E 'listening at|startup refused' "$D/out.txt" | sed -E 's#http://127.0.0.1:[0-9]+#http://127.0.0.1:<port>#'
  echo "exit=$rc  GET /health at t+5s -> ${health}"
}
probe "production, JWT_SECRET unset" -u JWT_SECRET "${common[@]}"
probe "production, JWT_SECRET empty" "${common[@]}" JWT_SECRET=
probe "production, JWT_SECRET whitespace-only (not in AC; observation)" "${common[@]}" "JWT_SECRET=   "
probe "production, JWT_SECRET set (124 = still running at timeout)" "${common[@]}" JWT_SECRET="$SIG"
probe "production, JWT_SECRET unset AND PRELOGIN_FAKE_KEY unset (which refusal wins)" -u JWT_SECRET -u PRELOGIN_FAKE_KEY NODE_ENV=production PORT=38891 HOST=127.0.0.1 DATABASE_URL="$D/p.db" TRUST_PROXY=203.0.113.10
probe "development, JWT_SECRET unset (124 = still running)" -u JWT_SECRET -u PRELOGIN_FAKE_KEY NODE_ENV=development PORT=38891 HOST=127.0.0.1 DATABASE_URL="$D/d.db"
probe "test, JWT_SECRET unset (124 = still running)" -u JWT_SECRET -u PRELOGIN_FAKE_KEY NODE_ENV=test PORT=38891 HOST=127.0.0.1 DATABASE_URL="$D/t.db"
echo "## secret value never in output"
echo "occurrences of the synthetic signing value in all output: $(grep -c "$SIG" "$D/all.txt")"
echo "occurrences of the dev fallback constant in all output: $(grep -c 'dev-jwt-secret' "$D/all.txt")"
rm -r "$D"
