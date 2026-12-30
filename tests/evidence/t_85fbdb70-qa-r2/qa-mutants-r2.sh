#!/usr/bin/env bash
# QA t_85fbdb70 review r2 mutants. Run from repo root of the merged tree (origin/master + PR #199 head).
# Runs ONLY the PR's own specs (no QA probe), so every kill is credited to the committed tests.
set -u
ROOT=$(pwd)
API=$ROOT/apps/services/api
EV=${EV:-/home/sap/.hermes/profiles/qa/cache/scratch/t85-r2/ev}
mkdir -p "$EV"
OUT=$EV/qa-mutants-r2.txt
: > "$OUT"
cd "$API" || exit 2
BK=$EV/src-backup
rm -rf "$BK" 2>/dev/null
cp -r src "$BK"

SPECS="tests/auth/change-password.test.ts tests/auth/proof-strip-on-error.test.ts"

apply() { # file sed-expr  -> returns 1 if not applied
  local f="$1" e="$2"
  sed -i "$e" "$f"
  if cmp -s "$f" "$BK/${f#src/}"; then echo "  SED DID NOT APPLY on $f" >> "$OUT"; return 1; fi
  diff -u "$BK/${f#src/}" "$f" | grep -E '^[-+][^-+]' >> "$OUT"
}
runspecs() {
  npx vitest run $SPECS 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g' | grep -E '^ FAIL |Tests +[0-9]|Test Files|timed out|proof-strip-on-error.test.ts:[0-9]+' | grep -vE 'node_modules' | sort -u >> "$OUT"
}
restore() { cp -r "$BK/." src/; }
m() { echo "=== $1 ===" >> "$OUT"; }
stage_all() { # stage
  local ok=1
  apply src/auth/change-password.ts "s/onError: stripOnError(/$1: stripOnError(/" || ok=0
  apply src/auth/unlock.ts "s/onError: stripOnError(/$1: stripOnError(/" || ok=0
  apply src/auth/register.ts "s/onError: stripOnError(/$1: stripOnError(/" || ok=0
  return $((1-ok))
}

m "CONTROL (no mutation)"; runspecs

m "Q1 change-password ignores lockout (clock +16 min)"
apply src/auth/change-password.ts 's/verifyAuthProofTx(tx, identifier, oldAuthProof, nowMs)/verifyAuthProofTx(tx, identifier, oldAuthProof, nowMs + 16 * 60 * 1000)/' && runspecs; restore

m "M2 change-password onError removed"
apply src/auth/change-password.ts "/onError: stripOnError(\['oldAuthProof', 'newAuthProof'\]),/d" && runspecs; restore
m "M3 unlock onError removed"
apply src/auth/unlock.ts "/onError: stripOnError(\['authProof'\]),/d" && runspecs; restore
m "M4 register onError removed"
apply src/auth/register.ts "/onError: stripOnError(\['authProof'\]),/d" && runspecs; restore
m "M5 change-password strips only oldAuthProof"
apply src/auth/change-password.ts "s/stripOnError(\['oldAuthProof', 'newAuthProof'\])/stripOnError(['oldAuthProof'])/" && runspecs; restore
m "QM7 change-password strips only newAuthProof"
apply src/auth/change-password.ts "s/stripOnError(\['oldAuthProof', 'newAuthProof'\])/stripOnError(['newAuthProof'])/" && runspecs; restore
m "M6 strip helper no-op"
apply src/auth/strip-proofs.ts 's/for (const key of keys) delete record\[key\];/void record;/' && runspecs; restore
m "QM9 strip helper over-strips every key"
apply src/auth/strip-proofs.ts 's/for (const key of keys) delete record\[key\];/for (const key of Object.keys(record)) delete record[key];/' && runspecs; restore

m "QM8 hook stage onError -> onSend (all three routes)"
stage_all onSend && runspecs; restore
m "QM10 hook stage onError -> onResponse (all three routes)"
stage_all onResponse && runspecs; restore
m "QM12 hook stage onError -> preSerialization (all three routes)"
stage_all preSerialization && runspecs; restore

# Per-conjunct: QM8 on ONE route at a time must kill exactly that route's preValidation + schema cases.
m "QM8a onError -> onSend on register only"
apply src/auth/register.ts 's/onError: stripOnError(/onSend: stripOnError(/' && runspecs; restore
m "QM8b onError -> onSend on unlock only"
apply src/auth/unlock.ts 's/onError: stripOnError(/onSend: stripOnError(/' && runspecs; restore
m "QM8c onError -> onSend on change-password only"
apply src/auth/change-password.ts 's/onError: stripOnError(/onSend: stripOnError(/' && runspecs; restore

restore
if diff -r "$BK" src > /dev/null; then echo "=== src restored identical ===" >> "$OUT"; else echo "=== src NOT restored ===" >> "$OUT"; fi
cd "$ROOT"; echo "git status: [$(git status --porcelain)]" >> "$OUT"
