#!/usr/bin/env bash
# Probe per-IP prelogin bucket with/without TRUST_PROXY. Synthetic values only.
cd "$1/apps/services/api" || exit 2
KEY=$(openssl rand -base64 32)
probe() { # $1 = TRUST_PROXY value ('' = unset)
  if [ -n "$1" ]; then export TRUST_PROXY="$1"; else unset TRUST_PROXY; fi
  NODE_ENV=production JWT_SECRET=synthetic-test PRELOGIN_FAKE_KEY="$KEY" PORT=3998 npx tsx src/index.ts >/dev/null 2>&1 &
  pid=$!; sleep 4
  req() { curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:3998/auth/prelogin \
      -H 'content-type: application/json' -H "X-Forwarded-For: $1" -d '{"identifier":"alice@example.test"}'; }
  codes=""; for i in $(seq 1 21); do codes="$codes $(req '198.51.100.1, 203.0.113.7')"; done
  echo "TRUST_PROXY='${1}': 21 reqs XFF='198.51.100.1, 203.0.113.7' ->$codes"
  echo "  next req XFF='198.51.100.1, 203.0.113.8' (other client, same forged left entry) -> $(req '198.51.100.1, 203.0.113.8')"
  echo "  next req XFF='2001:db8:1:2::1' -> $(req '2001:db8:1:2::1'); 20 more in same /64 (2001:db8:1:2::N):"
  c=""; for i in $(seq 2 21); do c="$c $(req "2001:db8:1:2::$i")"; done; echo "  ->$c"
  echo "  other /64 2001:db8:1:3::1 -> $(req '2001:db8:1:3::1')"
  kill $pid; wait $pid 2>/dev/null
}
probe '127.0.0.1'
probe ''
