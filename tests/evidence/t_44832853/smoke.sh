#!/usr/bin/env bash
# t_44832853 manual smoke of the real entry point (synthetic values, generated per run).
# Usage: bash smoke.sh  (from anywhere; prints a transcript; no value is echoed)
set -u
API="$(cd "$(dirname "$0")/../../../apps/services/api" && pwd)"
cd "$API"
D="$(mktemp -d)"
KEY="$(openssl rand -base64 32)"
common=(NODE_ENV=production PORT=0 HOST=127.0.0.1 DATABASE_URL="$D/s.db" PRELOGIN_FAKE_KEY="$KEY" TRUST_PROXY=203.0.113.10)

echo "## production, JWT_SECRET unset"
env -u JWT_SECRET "${common[@]}" timeout 15 npx tsx src/index.ts; echo "exit=$?"
echo "## production, JWT_SECRET empty"
env "${common[@]}" JWT_SECRET= timeout 15 npx tsx src/index.ts; echo "exit=$?"
echo "## production, JWT_SECRET set (124 = killed by timeout after 5 s, i.e. still running)"
env "${common[@]}" JWT_SECRET="synthetic-$(openssl rand -hex 16)" timeout 5 npx tsx src/index.ts; echo "exit=$?"
echo "## development, JWT_SECRET unset (124 = still running)"
env -u JWT_SECRET -u PRELOGIN_FAKE_KEY NODE_ENV=development PORT=0 HOST=127.0.0.1 DATABASE_URL="$D/d.db" timeout 5 npx tsx src/index.ts 2>&1 | grep -E "listening|refused|warn" | sed -E 's/"time":[0-9]+,//; s/"pid":[0-9]+,//; s/"hostname":"[^"]*",//'; echo "exit=${PIPESTATUS[0]}"
rm -r "$D"
