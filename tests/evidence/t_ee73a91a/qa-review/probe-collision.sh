#!/usr/bin/env bash
# QA probe runner: email/username collision, real code vs Q5 mutant. Run from apps/services/api.
set -u
S="${QA_SCRATCH:?set QA_SCRATCH to a dir holding the probe files}"
OUT=$S/ee73-probe-collision-out.txt
: > "$OUT"
cp "$S/ee73-probe-collision.test.ts" tests/auth/zz-qa-probe.test.ts
cp src/auth/prelogin.ts "$S/prelogin.ts.bak"
echo "== real code (head 2e8f9ec merged on master dd8121a)" >> "$OUT"
QA_PROBE_OUT="$OUT" npx vitest run tests/auth/zz-qa-probe.test.ts > "$S/ee73-probe-run1.txt" 2>&1; echo "vitest rc=$?" >> "$OUT"
grep -c 'return rows.find((row) => row.email === identifier) ?? rows\[0\];' src/auth/prelogin.ts >> "$OUT"
sed -i 's/return rows.find((row) => row.email === identifier) ?? rows\[0\];/return rows[0];/' src/auth/prelogin.ts
echo "== Q5 mutant (pickIdentifiedUser returns rows[0])" >> "$OUT"
QA_PROBE_OUT="$OUT" npx vitest run tests/auth/zz-qa-probe.test.ts > "$S/ee73-probe-run2.txt" 2>&1; echo "vitest rc=$?" >> "$OUT"
cp "$S/prelogin.ts.bak" src/auth/prelogin.ts
rm tests/auth/zz-qa-probe.test.ts
echo "== git status after cleanup:" >> "$OUT"
git status --porcelain >> "$OUT"
cat "$OUT"
