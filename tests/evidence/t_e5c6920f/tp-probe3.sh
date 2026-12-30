#!/usr/bin/env bash
# Probe: TRUST_PROXY unset in production — X-Forwarded-For ignored, one shared bucket.
cd "$1/apps/services/api" || exit 2
KEY=$(openssl rand -base64 32)
NODE_ENV=production JWT_SECRET=synthetic-test PRELOGIN_FAKE_KEY="$KEY" PORT=3997 ./node_modules/.bin/tsx src/index.ts > "$2" 2>&1 &
pid=$!; sleep 4
req() { curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:3997/auth/prelogin \
  -H 'content-type: application/json' -H "X-Forwarded-For: $1" -d '{"identifier":"alice@example.test"}'; }
c=""; for i in $(seq 1 20); do c="$c $(req "203.0.113.$i")"; done
echo "TRUST_PROXY unset: 20 reqs, each a different XFF ->$c"
echo "21st req, yet another XFF -> $(req 198.51.100.9)"
kill -TERM $pid; sleep 1
pkill -TERM -P $pid 2>/dev/null
echo "--- server output:"; cat "$2"
