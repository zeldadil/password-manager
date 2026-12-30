#!/usr/bin/env bash
# Probe: TRUST_PROXY=127.0.0.1 — IPv4-mapped XFF entry shares the IPv4 bucket. Synthetic values only.
cd "$1/apps/services/api" || exit 2
KEY=$(openssl rand -base64 32)
NODE_ENV=production JWT_SECRET=synthetic-test PRELOGIN_FAKE_KEY="$KEY" TRUST_PROXY=127.0.0.1 PORT=3996 ./node_modules/.bin/tsx src/index.ts >/dev/null 2>&1 &
pid=$!; sleep 4
req() { curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:3996/auth/prelogin \
  -H 'content-type: application/json' -H "X-Forwarded-For: $1" -d '{"identifier":"alice@example.test"}'; }
c=""; for i in $(seq 1 10); do c="$c $(req '203.0.113.50')"; done
for i in $(seq 1 10); do c="$c $(req '::ffff:203.0.113.50')"; done
echo "TRUST_PROXY=127.0.0.1: 10 reqs XFF=203.0.113.50 + 10 reqs XFF=::ffff:203.0.113.50 ->$c"
echo "21st req XFF=203.0.113.50 -> $(req '203.0.113.50')"
kill -TERM $pid; sleep 1
