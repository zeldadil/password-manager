#!/usr/bin/env bash
# Probe TRUST_PROXY startup behaviour. Synthetic values only.
cd "$1/apps/services/api" || exit 2
KEY=$(openssl rand -base64 32)
run() { # $1=label, rest = env assignments
  label=$1; shift
  out=$(env "$@" PORT=3999 timeout 6 npx tsx src/index.ts 2>&1); code=$?
  echo "=== $label -> exit $code"
  echo "$out" | grep -v '^$' | grep -v '"level":30' | head -4
}
for v in 'true' '1' '2' 'loopback' '10.0.0.0/255.0.0.0' '127.0.0.1,' '127.0.0.1,,10.0.0.1' 'proxy.example.test' '10.0.0.0/33'; do
  run "dev TRUST_PROXY=$v" NODE_ENV=development TRUST_PROXY="$v"
  run "prod TRUST_PROXY=$v" NODE_ENV=production JWT_SECRET=synthetic-test PRELOGIN_FAKE_KEY="$KEY" TRUST_PROXY="$v"
done
run "test TRUST_PROXY=true" NODE_ENV=test TRUST_PROXY=true
run "prod unset (124 = timeout, i.e. still running)" NODE_ENV=production JWT_SECRET=synthetic-test PRELOGIN_FAKE_KEY="$KEY"
run "prod empty" NODE_ENV=production JWT_SECRET=synthetic-test PRELOGIN_FAKE_KEY="$KEY" TRUST_PROXY=
run "prod valid list" NODE_ENV=production JWT_SECRET=synthetic-test PRELOGIN_FAKE_KEY="$KEY" TRUST_PROXY='127.0.0.1,10.0.0.0/8,fd00::/8'
run "dev unset" NODE_ENV=development
