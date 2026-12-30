#!/usr/bin/env bash
# QA t_85fbdb70 review mutants. Run from repo root of the merged tree (master + PR #199).
set -u
ROOT=$(pwd)
API=$ROOT/apps/services/api
EV=/home/sap/.hermes/profiles/qa/cache/scratch/t85-ev
OUT=$EV/qa-mutants.txt
export QA_PROBE_OUT=$EV/qa-probe-p3-out.txt
: > "$OUT"; : > "$QA_PROBE_OUT"
cd "$API" || exit 2
BK=$EV/src-backup
cp -r src "$BK"
cp "$EV/qa-probe-p3.test.ts" tests/auth/qa-probe-p3.test.ts

SPECS="tests/auth/change-password.test.ts tests/auth/proof-strip-on-error.test.ts tests/auth/qa-probe-p3.test.ts"

apply() { # file sed-expr  -> returns 1 if not applied
  local f="$1" e="$2"
  sed -i "$e" "$f"
  if cmp -s "$f" "$BK/${f#src/}"; then echo "  SED DID NOT APPLY on $f" >> "$OUT"; return 1; fi
  diff -u "$BK/${f#src/}" "$f" | grep -E '^[-+][^-+]' >> "$OUT"
}
runspecs() {
  echo "  --- QA_PROBE P3:" >> "$OUT"; echo "### $1" >> "$QA_PROBE_OUT"
  npx vitest run $SPECS 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g' | grep -E '^ FAIL |Tests +[0-9]|Test Files|timed out' >> "$OUT"
}
restore() { cp -r "$BK/." src/; }

m() { echo "=== $1 ===" >> "$OUT"; }

m "CONTROL (no mutation)"; runspecs control

m "Q1 change-password ignores lockout (clock +16 min)"
apply src/auth/change-password.ts 's/verifyAuthProofTx(tx, identifier, oldAuthProof, nowMs)/verifyAuthProofTx(tx, identifier, oldAuthProof, nowMs + 16 * 60 * 1000)/' && runspecs Q1; restore

m "M2 change-password onError removed"
apply src/auth/change-password.ts "/onError: stripOnError(\['oldAuthProof', 'newAuthProof'\]),/d" && runspecs M2; restore
m "M3 unlock onError removed"
apply src/auth/unlock.ts "/onError: stripOnError(\['authProof'\]),/d" && runspecs M3; restore
m "M4 register onError removed"
apply src/auth/register.ts "/onError: stripOnError(\['authProof'\]),/d" && runspecs M4; restore
m "M5 change-password strips only oldAuthProof"
apply src/auth/change-password.ts "s/stripOnError(\['oldAuthProof', 'newAuthProof'\])/stripOnError(['oldAuthProof'])/" && runspecs M5; restore
m "QM7 change-password strips only newAuthProof"
apply src/auth/change-password.ts "s/stripOnError(\['oldAuthProof', 'newAuthProof'\])/stripOnError(['newAuthProof'])/" && runspecs QM7; restore
m "M6 strip helper no-op"
apply src/auth/strip-proofs.ts 's/for (const key of keys) delete record\[key\];/void record;/' && runspecs M6; restore
m "QM9 strip helper over-strips every key"
apply src/auth/strip-proofs.ts 's/for (const key of keys) delete record\[key\];/for (const key of Object.keys(record)) delete record[key];/' && runspecs QM9; restore
m "QM8 hook stage onError -> onSend (all three routes)"
ok=1
apply src/auth/change-password.ts 's/onError: stripOnError(/onSend: stripOnError(/' || ok=0
apply src/auth/unlock.ts 's/onError: stripOnError(/onSend: stripOnError(/' || ok=0
apply src/auth/register.ts 's/onError: stripOnError(/onSend: stripOnError(/' || ok=0
[ $ok = 1 ] && runspecs QM8; restore
m "QM10 hook stage onError -> onResponse (all three routes)"
ok=1
apply src/auth/change-password.ts 's/onError: stripOnError(/onResponse: stripOnError(/' || ok=0
apply src/auth/unlock.ts 's/onError: stripOnError(/onResponse: stripOnError(/' || ok=0
apply src/auth/register.ts 's/onError: stripOnError(/onResponse: stripOnError(/' || ok=0
[ $ok = 1 ] && runspecs QM10; restore

rm -f tests/auth/qa-probe-p3.test.ts
restore
if diff -r "$BK" src > /dev/null; then echo "=== src restored identical ===" >> "$OUT"; else echo "=== src NOT restored ===" >> "$OUT"; fi
cd "$ROOT"; echo "git status: [$(git status --porcelain)]" >> "$OUT"
