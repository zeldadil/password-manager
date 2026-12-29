#!/usr/bin/env bash
# BE-OPB-4 (t_9a736039) — real process start check: NODE_ENV=production without
# PRELOGIN_FAKE_KEY must refuse to start (exit 1); with a valid synthetic key
# it must listen and answer POST /auth/prelogin with 200.
# Run from the repo root: bash tests/evidence/t_9a736039/startup.sh
set -u
cd apps/services/api || exit 2
TMPDB=$(mktemp -d)
export DATABASE_URL="$TMPDB/startup.db"
export PORT=38931 HOST=127.0.0.1 NODE_ENV=production
export JWT_SECRET="synthetic-$(openssl rand -hex 16)"

echo "== 1. production, PRELOGIN_FAKE_KEY unset"
unset PRELOGIN_FAKE_KEY
timeout 30 npx tsx src/index.ts; echo "exit code: $?"

echo "== 2. production, PRELOGIN_FAKE_KEY = 31 bytes (malformed)"
PRELOGIN_FAKE_KEY="$(openssl rand -base64 31)" timeout 30 npx tsx src/index.ts; echo "exit code: $?"

echo "== 3. production, valid synthetic 32-byte key"
npx tsx src/migrate.ts >/dev/null 2>&1 || true
PRELOGIN_FAKE_KEY="$(openssl rand -base64 32)" npx tsx src/index.ts >/dev/null 2>&1 &
PID=$!
for _ in $(seq 1 30); do
  curl -s -o /dev/null "http://127.0.0.1:$PORT/health" && break
  sleep 0.5
done
code=$(curl -s -o "$TMPDB/body.json" -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -d '{"identifier":"nobody@example.test"}' "http://127.0.0.1:$PORT/auth/prelogin")
echo "POST /auth/prelogin → HTTP $code, keys: $(grep -o '"[a-zA-Z]*":' "$TMPDB/body.json" | tr -d '\n')"
kill "$PID" 2>/dev/null; wait "$PID" 2>/dev/null
rm -rf "$TMPDB"
