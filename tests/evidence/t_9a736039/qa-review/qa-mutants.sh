#!/usr/bin/env bash
# QA (t_9a736039) — reviewer mutation set, distinct from the implementer's M1..M15.
# Run from the repo root of (origin/master + PR #179 head). Each mutant must
# apply exactly once (else NOT-APPLIED), runs the two prelogin suites, restores.
set -u
API=apps/services/api
cd "$API" || exit 2
BK=$(mktemp -d)
cp src/auth/prelogin.ts src/auth/prelogin-key.ts src/auth/ip-rate-limit.ts "$BK/"
restore() { cp "$BK/prelogin.ts" "$BK/prelogin-key.ts" "$BK/ip-rate-limit.ts" src/auth/; }
trap restore EXIT

run() {
  local name="$1" file="$2" old="$3" new="$4"
  restore
  QA_OLD="$old" QA_NEW="$new" QA_FILE="$file" node ../../../../ev/replace-once.mjs || { echo "NOT-APPLIED  $name"; return; }
  out=$(npx vitest run tests/auth/prelogin.test.ts tests/auth/prelogin-unit.test.ts 2>&1)
  if [ $? -eq 0 ]; then
    echo "SURVIVED     $name"
  else
    fails=$(printf '%s\n' "$out" | grep -cE '^ +(×|FAIL)' )
    to=$(printf '%s\n' "$out" | grep -c 'timed out')
    echo "KILLED       $name  (fail-lines=$fails timeouts=$to)"
  fi
}

run "Q1 limit 19/min (< instead of <=)" src/auth/ip-rate-limit.ts 'allowed: w.count <= limit' 'allowed: w.count < limit'
run "Q2 HMAC-SHA512 truncated (nearest alternative hash)" src/auth/prelogin.ts "createHmac('sha256', preloginFakeKey)" "createHmac('sha512', preloginFakeKey)"
run "Q3 salt prefix without trailing slash" src/auth/prelogin.ts "export const FAKE_SALT_PREFIX = 'pm-v1/fake-salt/';" "export const FAKE_SALT_PREFIX = 'pm-v1/fake-salt';"
run "Q4 secret prefix without trailing slash" src/auth/prelogin.ts "export const FAKE_SECRET_PREFIX = 'pm-v1/fake-secret/';" "export const FAKE_SECRET_PREFIX = 'pm-v1/fake-secret';"
run "Q5 no Retry-After header" src/auth/prelogin.ts "reply.header('retry-after', String(decision.retryAfterSec));" ""
run "Q6 limiter keyed by identifier-less constant per route+ip prefix /24" src/auth/prelogin.ts "limiter.hit(request.ip)" "limiter.hit(request.ip.split('.').slice(0,3).join('.'))"
run "Q7 fake kdfParams differ (memory+1)" src/auth/prelogin.ts "{ ...KDF_PARAMS };" "{ ...KDF_PARAMS, memory: KDF_PARAMS.memory + 1 };"
run "Q8 canonical-base64 re-encode check removed" src/auth/prelogin-key.ts " || key.toString('base64') !== value" ""
run "Q9 email-over-username priority removed" src/auth/prelogin.ts "rows.find((row) => row.email === identifier) ?? rows[0]" "rows[rows.length - 1]"
run "Q10 identifier normalised with NFKC added" src/auth/prelogin.ts "return identifier.trim().toLowerCase();" "return identifier.normalize('NFKC').trim().toLowerCase();"
run "Q11 sweep deletes live windows" src/auth/ip-rate-limit.ts "if (t - w.start >= windowMs) windows.delete(key);" "windows.delete(key);"
run "Q12 trustProxy-like: key on x-forwarded-for when present" src/auth/prelogin.ts "limiter.hit(request.ip)" "limiter.hit(String(request.headers['x-forwarded-for'] ?? request.ip))"
run "Q13 ephemeral key in production instead of throw" src/auth/prelogin-key.ts "throw new Error(\`\${PRELOGIN_FAKE_KEY_ENV} must be set in production\`);" "return { key: randomBytes(PRELOGIN_FAKE_KEY_BYTES), ephemeral: true };"
run "Q14 max identifier length 254" src/auth/prelogin.ts "export const MAX_IDENTIFIER_LENGTH = 320;" "export const MAX_IDENTIFIER_LENGTH = 254;"

restore
trap - EXIT
for f in prelogin.ts prelogin-key.ts ip-rate-limit.ts; do
  cmp -s "src/auth/$f" "$BK/$f" && echo "restored     src/auth/$f" || echo "NOT RESTORED src/auth/$f"
done
rm -rf "$BK"
git status --porcelain -- src
