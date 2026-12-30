#!/usr/bin/env bash
# t_85fbdb70 negative controls. Usage: bash mutants.sh <api-dir> <abs-out-file>
# Each mutant: back up src to a unique dir, sed, run the target specs, restore.
set -u
API="$1"; OUT="$2"
cd "$API" || exit 2
BK="${TMPDIR:-/tmp}/t85fb-src-$$"
cp -r src "$BK"
: > "$OUT"

run() { # name, sed-file, sed-expr, specs...
  local name="$1" file="$2" expr="$3"; shift 3
  sed -i "$expr" "$file"
  if cmp -s "$file" "$BK/${file#src/}"; then
    echo "=== $name: SED DID NOT APPLY ===" >> "$OUT"
  else
    echo "=== $name ===" >> "$OUT"
    diff -u "$BK/${file#src/}" "$file" >> "$OUT"
    npx vitest run "$@" 2>&1 | grep -E '^ FAIL |Tests +[0-9]|Test Files' >> "$OUT"
  fi
  cp "$BK/${file#src/}" "$file"
}

run "Q1 change-password ignores lockout (clock +16 min)" src/auth/change-password.ts \
  's/verifyAuthProofTx(tx, identifier, oldAuthProof, nowMs)/verifyAuthProofTx(tx, identifier, oldAuthProof, nowMs + 16 * 60 * 1000)/' \
  tests/auth/change-password.test.ts

if [ -f src/auth/strip-proofs.ts ]; then
  run "M2 change-password onError strip removed" src/auth/change-password.ts \
    "/onError: stripOnError(\['oldAuthProof', 'newAuthProof'\]),/d" tests/auth/proof-strip-on-error.test.ts
  run "M3 unlock onError strip removed" src/auth/unlock.ts \
    "/onError: stripOnError(\['authProof'\]),/d" tests/auth/proof-strip-on-error.test.ts
  run "M4 register onError strip removed" src/auth/register.ts \
    "/onError: stripOnError(\['authProof'\]),/d" tests/auth/proof-strip-on-error.test.ts
  run "M5 change-password strips only oldAuthProof" src/auth/change-password.ts \
    "s/onError: stripOnError(\['oldAuthProof', 'newAuthProof'\]),/onError: stripOnError(['oldAuthProof']),/" tests/auth/proof-strip-on-error.test.ts
  run "M6 strip helper is a no-op" src/auth/strip-proofs.ts \
    's/for (const key of keys) delete record\[key\];/void record;/' tests/auth/proof-strip-on-error.test.ts
fi

cp -r "$BK/." src/
if diff -r "$BK" src > /dev/null; then echo "=== src restored: identical to backup ===" >> "$OUT"; else echo "=== src NOT restored ===" >> "$OUT"; fi
