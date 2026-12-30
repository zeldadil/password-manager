#!/usr/bin/env bash
# t_61eb3e4a — negative controls (mutants) for ADR-008 C §11.
# Each mutant breaks one rule in src/, runs the two suites, and must make at
# least one test FAIL ("KILLED"). src/ is restored after every mutant.
#
# Usage (from anywhere): bash tests/evidence/t_61eb3e4a/mutants.sh <absolute-output-file>
set -u
OUT="${1:?absolute output path required}"
REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
API="$REPO/apps/services/api"
BACKUP="${TMPDIR:-/tmp}/t61eb3e4a-src-$$"
cp -r "$API/src" "$BACKUP"
SUITES="tests/client-ip.unit.test.ts tests/auth/prelogin-trust-proxy.test.ts"

: > "$OUT"
run() {
  local id="$1" desc="$2" file="$3" expr="$4"
  cp "$BACKUP/$file" "$API/src/$file"
  sed -i "$expr" "$API/src/$file"
  if cmp -s "$BACKUP/$file" "$API/src/$file"; then
    echo "$id NOT-APPLIED ($desc)" | tee -a "$OUT"; return
  fi
  local log
  log="$(cd "$API" && npx vitest run $SUITES 2>&1)"
  local summary
  summary="$(echo "$log" | grep -E '^ +Tests ' | tr -s ' ')"
  if echo "$log" | grep -qE 'Tests .*failed'; then
    echo "$id KILLED   — $desc —$summary" | tee -a "$OUT"
    echo "$log" | grep -E '^ +(×|FAIL) ' | head -8 | sed 's/^/      /' >> "$OUT"
  else
    echo "$id SURVIVED — $desc —$summary" | tee -a "$OUT"
  fi
  cp "$BACKUP/$file" "$API/src/$file"
}

run M1 "trustProxy forced to true (trust any XFF)" server.ts 's/^    trustProxy,$/    trustProxy: true,/'
run M2 "TRUST_PROXY ignored (trustProxy always false)" server.ts 's/^    trustProxy,$/    trustProxy: false,/'
run M3 "hop count 1 instead of the allow-list" server.ts 's/^    trustProxy,$/    trustProxy: trustProxy === false ? false : 1,/'
run M4 "limiter keyed on raw request.ip (no rateLimitKey)" auth/prelogin.ts 's/limiter.hit(rateLimitKey(request.ip))/limiter.hit(request.ip)/'
run M5 "limiter keyed on the LEFTMOST X-Forwarded-For entry" auth/prelogin.ts "s/limiter.hit(rateLimitKey(request.ip))/limiter.hit(rateLimitKey(String(request.headers['x-forwarded-for'] ?? request.ip).split(',')[0]!.trim()))/"
run M6 "no IPv4-mapped conversion (mapped falls into the /64 rule)" client-ip.ts 's/^  if (mapped) {$/  if (mapped \&\& false) {/'
run M7 "IPv4-mapped keyed as the raw string" client-ip.ts 's/^  if (mapped) {$/  if (mapped) { return ip;/'
run M8 "/48 instead of /64" client-ip.ts 's/h.slice(0, 4)/h.slice(0, 3)/'
run M9 "full address instead of /64" client-ip.ts 's/h.slice(0, 4)/h.slice(0, 8)/'
run M10 "'true' accepted" client-ip.ts "s/entry.toLowerCase() === 'true'/entry.toLowerCase() === 'never'/"
run M11 "hop counts accepted" client-ip.ts 's#/^\\d+\$/.test(entry)#false#'
run M12 "invalid entries accepted (no IP/CIDR check)" client-ip.ts 's/isIP(entry) === 0 \&\& !isCidr(entry)/false/'
run M13 "production warning removed" server.ts "s/trustProxy === false \&\& process.env.NODE_ENV === 'production'/false/"
run M14 "warning logged in every environment" server.ts "s/trustProxy === false \&\& process.env.NODE_ENV === 'production'/trustProxy === false/"
run M15 "warning also logged on every prelogin request" auth/prelogin.ts 's/        const decision = limiter.hit(/        request.log.warn("TRUST_PROXY is not set in production"); const decision = limiter.hit(/'
# Round 2 (qa r1): D1 — the default production path (no logger option, as
# src/index.ts) must still print the warning; Q1 — each zero-group conjunct of
# the IPv4-mapped check is pinned.
run M16 "default path: no stderr fallback (warning only via the disabled logger)" server.ts 's/^    else console.warn(`\[api\] warning: ${warning}`);$//'
run M17 "logger set but the warning goes to stderr instead of the logger" server.ts 's/^    if (logger) server.log.warn(warning);$/    if (false) server.log.warn(warning);/'
run M18 "IPv4-mapped check without the h[4] === 0 conjunct" client-ip.ts 's/ \&\& h\[4\] === 0//'
run M19 "IPv4-mapped check without the h[3] === 0 conjunct" client-ip.ts 's/ \&\& h\[3\] === 0//'

cp -r "$BACKUP/." "$API/src/"
if diff -r "$BACKUP" "$API/src" > /dev/null; then echo "src restored: identical to backup" | tee -a "$OUT"; else echo "src NOT restored" | tee -a "$OUT"; fi
