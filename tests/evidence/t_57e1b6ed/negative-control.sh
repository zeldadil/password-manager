#!/usr/bin/env bash
# t_57e1b6ed — negative controls for the catch-all /0 refusal in parseTrustProxy.
# Usage (from the repo root): bash tests/evidence/t_57e1b6ed/negative-control.sh <ABSOLUTE-output-file>
# Each mutant edits apps/services/api/src/client-ip.ts, runs the two TRUST_PROXY
# suites, then restores the file from a unique backup. A mutant is KILLED when
# vitest exits non-zero.
set -u
OUT="$1"
ROOT="$(pwd)"
SRC="$ROOT/apps/services/api/src/client-ip.ts"
BAK="${TMPDIR:-/tmp}/client-ip-t_57e1b6ed-$$.ts"
cp "$SRC" "$BAK"
: > "$OUT"

run() {
  local name="$1"
  (cd "$ROOT/apps/services/api" && npx vitest run tests/client-ip.unit.test.ts tests/auth/prelogin-trust-proxy.test.ts > "$OUT.$name.log" 2>&1)
  local rc=$?
  local summary
  summary="$(grep -E '^ +Tests ' "$OUT.$name.log" | tail -1)"
  if [ "$name" = "M0-baseline" ]; then
    if [ "$rc" -eq 0 ]; then echo "$name: PASS —$summary" >> "$OUT"; else echo "$name: FAIL (vitest exit $rc) —$summary" >> "$OUT"; fi
  elif [ "$rc" -ne 0 ]; then echo "$name: KILLED (vitest exit $rc) —$summary" >> "$OUT"; else echo "$name: SURVIVED —$summary" >> "$OUT"; fi
  cp "$BAK" "$SRC"
}

# M0 baseline (no mutation): must pass.
run M0-baseline

# M1 rule removed: the whole `/0` refusal deleted.
sed -i "s/if (isCidr(entry) \&\& Number(entry.slice(entry.indexOf('\/') + 1)) === 0) {/if (false) {/" "$SRC"
grep -q 'if (false) {' "$SRC" || echo "M1: sed did not apply" >> "$OUT"
run M1-rule-removed

# M2 only the literal '/0' string refused (misses /00, ::/000 spelled prefixes).
sed -i "s/if (isCidr(entry) \&\& Number(entry.slice(entry.indexOf('\/') + 1)) === 0) {/if (entry.endsWith('\/0') \&\& !entry.endsWith('\/00')) {/" "$SRC"
grep -q "endsWith('/0')" "$SRC" || echo "M2: sed did not apply" >> "$OUT"
run M2-literal-slash0-only

# M3 off by one: prefix <= 1 refused (would refuse legitimate /1 ranges).
sed -i "s/if (isCidr(entry) \&\& Number(entry.slice(entry.indexOf('\/') + 1)) === 0) {/if (isCidr(entry) \&\& Number(entry.slice(entry.indexOf('\/') + 1)) <= 1) {/" "$SRC"
grep -q '<= 1) {' "$SRC" || echo "M3: sed did not apply" >> "$OUT"
run M3-refuse-prefix-le-1

# M4 IPv4 only: IPv6 ::/0 not refused.
sed -i "s/if (isCidr(entry) \&\& Number(entry.slice(entry.indexOf('\/') + 1)) === 0) {/if (isCidr(entry) \&\& isIPv4(entry.slice(0, entry.indexOf('\/'))) \&\& Number(entry.slice(entry.indexOf('\/') + 1)) === 0) {/" "$SRC"
grep -q 'isIPv4(entry.slice' "$SRC" || echo "M4: sed did not apply" >> "$OUT"
run M4-ipv4-only

if cmp -s "$BAK" "$SRC"; then echo "src restored: yes" >> "$OUT"; else echo "src restored: NO" >> "$OUT"; fi
cat "$OUT"
