#!/usr/bin/env bash
# BE-OPB-4 (t_9a736039) — mutation check for POST /auth/prelogin.
# Each mutant edits one source file with sed, runs the two prelogin suites, and
# restores the file from a backup. A mutant is KILLED when vitest exits non-zero.
# Run from the repo root: bash tests/evidence/t_9a736039/mutants.sh
set -u
API=apps/services/api
cd "$API" || exit 2
BK=$(mktemp -d)
cp src/auth/prelogin.ts src/auth/prelogin-key.ts src/auth/ip-rate-limit.ts "$BK/"

restore() { cp "$BK/prelogin.ts" "$BK/prelogin-key.ts" "$BK/ip-rate-limit.ts" src/auth/; }
trap restore EXIT

run() {
  local name="$1" file="$2" expr="$3"
  restore
  sed -i "$expr" "$file"
  if cmp -s "$file" "$BK/$(basename "$file")"; then
    echo "NOT-APPLIED  $name"; return
  fi
  if npx vitest run tests/auth/prelogin.test.ts tests/auth/prelogin-unit.test.ts >/dev/null 2>&1; then
    echo "SURVIVED     $name"
  else
    echo "KILLED       $name"
  fi
}

run "M1 no lowercase"                 src/auth/prelogin.ts     's/return identifier.trim().toLowerCase();/return identifier.trim();/'
run "M2 no trim"                      src/auth/prelogin.ts     's/return identifier.trim().toLowerCase();/return identifier.toLowerCase();/'
run "M3 swapped prefixes"             src/auth/prelogin.ts     "s#export const FAKE_SALT_PREFIX = 'pm-v1/fake-salt/';#export const FAKE_SALT_PREFIX = 'pm-v1/fake-secret/';#"
run "M4 salt from HMAC tail"          src/auth/prelogin.ts     's/mac(FAKE_SALT_PREFIX).subarray(0, PRELOGIN_SALT_BYTES)/mac(FAKE_SALT_PREFIX).subarray(16, 32)/'
run "M5 fresh randomness per call"    src/auth/prelogin.ts     "s/deriveFakePreloginParams(preloginFakeKey, identifier);/deriveFakePreloginParams(createHmac('sha256', String(Math.random())).digest(), identifier);/"
run "M6 known account gets fake params" src/auth/prelogin.ts   's/const { salt, verifierSecret } = user ?? fake;/const { salt, verifierSecret } = fake;/'
run "M7 limit off by one (21/min)"    src/auth/ip-rate-limit.ts 's/allowed: w.count <= limit/allowed: w.count <= limit + 1/'
run "M8 window never resets"          src/auth/ip-rate-limit.ts 's/if (!w || t - w.start >= windowMs) {/if (!w) {/'
run "M9 limiter keyed globally"       src/auth/prelogin.ts     's/limiter.hit(request.ip)/limiter.hit("all")/'
run "M10 prelogin bumps failed_attempts" src/auth/prelogin.ts  's/const user = await findUser(identifier);/const user = await findUser(identifier); if (user) await db.update(users).set({ failedAttempts: user.failedAttempts + 1 }).where(eq(users.id, user.id));/'
run "M11 no production check"         src/auth/prelogin-key.ts "s/if (env.NODE_ENV === 'production') {/if (false) {/"
run "M12 key length not enforced"     src/auth/prelogin-key.ts 's/key.length !== PRELOGIN_FAKE_KEY_BYTES ||/false ||/; s#/^\[A-Za-z0-9+/\]{43}=\$/#/^[A-Za-z0-9+/=]+$/#'
run "M13 key logged"                  src/auth/prelogin.ts     "s/const { preloginFakeKey } = opts;/const { preloginFakeKey } = opts; server.log.info(preloginFakeKey.toString('base64'));/"
run "M14 identifier logged"           src/auth/prelogin.ts     "s/const fake = deriveFakePreloginParams/request.log.info({ identifier }, 'prelogin'); const fake = deriveFakePreloginParams/"
run "M15 limit after validation (handler)" src/auth/prelogin.ts 's/onRequest: async/preHandler: async/'

restore
trap - EXIT
for f in prelogin.ts prelogin-key.ts ip-rate-limit.ts; do
  cmp -s "src/auth/$f" "$BK/$f" && echo "restored     src/auth/$f" || echo "NOT RESTORED src/auth/$f"
done
rm -rf "$BK"
