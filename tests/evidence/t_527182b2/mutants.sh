#!/usr/bin/env bash
# t_527182b2 — negative controls for tests/auth/register-abuse.test.ts.
# Each mutant edits apps/services/api/src with sed, runs the suite, records
# whether it was KILLED (suite fails) or SURVIVED, then restores src.
# Usage (from apps/services/api): bash <abs path>/mutants.sh <abs output file>
set -u
OUT="${1:?absolute output path}"
BACKUP="${TMPDIR:-/tmp}/t527-src-$$"
cp -r src "$BACKUP"
: > "$OUT"

run() {
  local name="$1"; shift
  cp -r "$BACKUP"/. src/
  for expr in "$@"; do
    local file="${expr%%|*}" script="${expr#*|}"
    sed -i "$script" "src/$file"
  done
  if diff -rq "$BACKUP" src > /dev/null; then
    echo "$name: NOT APPLIED (sed matched nothing)" | tee -a "$OUT"
    return
  fi
  if npx vitest run tests/auth/register-abuse.test.ts > /dev/null 2>&1; then
    echo "$name: SURVIVED" | tee -a "$OUT"
  else
    echo "$name: KILLED" | tee -a "$OUT"
  fi
}

run "M1 limiter never refuses" 'auth/register.ts|s/if (!decision.allowed) {/if (false) {/'
run "M2 REGISTRATION_ENABLED ignored" 'auth/register.ts|s/if (!registrationEnabled) throw registrationClosed();//'
run "M3 key = raw request.ip (no IPv6 \/64)" 'auth/register.ts|s/limiter.hit(rateLimitKey(request.ip))/limiter.hit(request.ip)/'
run "M4 checks moved after body parsing (preHandler)" 'auth/register.ts|s/      onRequest: async (request: FastifyRequest, reply: FastifyReply) => {/      preHandler: async (request: FastifyRequest, reply: FastifyReply) => {/'
run "M5 limit 21" 'auth/register.ts|s/export const REGISTER_RATE_LIMIT = 20;/export const REGISTER_RATE_LIMIT = 21;/'
run "M6 invalid value fails open (true)" "auth/registration-config.ts|s/  throw new Error(\`\${REGISTRATION_ENABLED_ENV} must be/  return true; throw new Error(\`\${REGISTRATION_ENABLED_ENV} must be/"
run "M7 any non-true value closes" "auth/registration-config.ts|s/  if (value === 'false') return false;/  return false;/"
run "M8 value not lowercased" 'auth/registration-config.ts|s/.trim().toLowerCase();/.trim();/'
run "M9 403 reason leaks in message (custom reply)" "auth/register.ts|s/if (!registrationEnabled) throw registrationClosed();/if (!registrationEnabled) return reply.code(403).send({ error: 'Forbidden', message: 'Registration is disabled' });/"
run "M10 server ignores env (always open)" 'server.ts|s/registrationEnabled });/registrationEnabled: true });/'
run "M11 key ignores TRUST_PROXY (socket address)" 'auth/register.ts|s/limiter.hit(rateLimitKey(request.ip))/limiter.hit(rateLimitKey(request.socket.remoteAddress ?? ""))/'

cp -r "$BACKUP"/. src/
if diff -rq "$BACKUP" src > /dev/null; then echo "src restored" | tee -a "$OUT"; else echo "SRC NOT RESTORED" | tee -a "$OUT"; fi
