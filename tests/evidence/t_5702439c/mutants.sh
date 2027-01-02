#!/usr/bin/env bash
# Mutation run for t_5702439c: each mutant brings back one removed piece of the
# crypto server barrel; tests/server-barrel-surface.test.ts must go red on each.
# Usage: bash tests/evidence/t_5702439c/mutants.sh <absolute output file>
set -u
OUT="$1"
REPO="$(git rev-parse --show-toplevel)"
PKG="$REPO/packages/crypto"
BK="${TMPDIR:-/tmp}/t_5702439c-bk-$$"
mkdir -p "$BK"
cp -r "$PKG/src" "$BK/src"
cp "$PKG/package.json" "$BK/package.json"

restore() {
  cp "$BK"/src/* "$PKG/src/"
  for f in "$PKG"/src/*; do [ -e "$BK/src/$(basename "$f")" ] || rm -f "$f"; done
  cp "$BK/package.json" "$PKG/package.json"
}

run() {
  local name="$1"
  ( cd "$PKG" && npx vitest run tests/server-barrel-surface.test.ts >"$BK/out.txt" 2>&1 )
  local rc=$?
  local summary
  summary="$(grep -E '^ +Tests ' "$BK/out.txt" | sed 's/\x1b\[[0-9;]*m//g' | tr -s ' ')"
  if [ "$name" = "control" ]; then
    [ $rc -eq 0 ] && echo "PASS control (green):$summary" >>"$OUT" || echo "FAIL control is red:$summary" >>"$OUT"
  else
    [ $rc -ne 0 ] && echo "KILLED $name:$summary" >>"$OUT" || echo "SURVIVED $name:$summary" >>"$OUT"
  fi
  restore
}

: >"$OUT"
echo "base commit: $(git -C "$REPO" rev-parse HEAD)" >>"$OUT"
run control

# M1: jwt.ts back and re-exported from the barrel
git -C "$REPO" show origin/master:packages/crypto/src/jwt.ts >"$PKG/src/jwt.ts"
echo "export * from './jwt';" >>"$PKG/src/index.ts"
run "M1 jwt.ts restored + export * from './jwt'"

# M2: jwt.ts file back, NOT exported (reachable by a deep import)
git -C "$REPO" show origin/master:packages/crypto/src/jwt.ts >"$PKG/src/jwt.ts"
run "M2 jwt.ts file restored, not exported"

# M3: vault.ts back and re-exported
git -C "$REPO" show origin/master:packages/crypto/src/vault.ts >"$PKG/src/vault.ts"
echo "export * from './vault';" >>"$PKG/src/index.ts"
run "M3 vault.ts restored + export * from './vault'"

# M4: the original master barrel (server derivation + vault + jwt), all files back
git -C "$REPO" show origin/master:packages/crypto/src/index.ts >"$PKG/src/index.ts"
git -C "$REPO" show origin/master:packages/crypto/src/jwt.ts >"$PKG/src/jwt.ts"
git -C "$REPO" show origin/master:packages/crypto/src/vault.ts >"$PKG/src/vault.ts"
run "M4 master src/index.ts + jwt.ts + vault.ts"

# M5: only deriveVaultKey re-added to the barrel (native argon2 import + export)
cat >>"$PKG/src/index.ts" <<'EOF'
import argon2 from 'argon2';
export async function deriveVaultKey(p: Buffer, s: Buffer): Promise<Buffer> {
  return Buffer.from(await argon2.hash(p, { type: argon2.argon2id, salt: s, raw: true }));
}
EOF
run "M5 deriveVaultKey re-added to src/index.ts"

# M6: a native argon2 import alone in a src module (no new export)
sed -i "1i import 'argon2';" "$PKG/src/aead.ts"
run "M6 native argon2 import in src/aead.ts"

# M7: unexported helper named like a removed function inside a src module
echo "function unlockVaultKey(): void {}; void unlockVaultKey;" >>"$PKG/src/aead.ts"
run "M7 unexported unlockVaultKey defined in src/aead.ts"

# M8: a new package.json subpath that would re-open a module
sed -i 's#"./kdf-params": "./src/kdf-params.ts",#"./kdf-params": "./src/kdf-params.ts",\n    "./jwt": "./src/jwt.ts",#' "$PKG/package.json"
run "M8 package.json exports ./jwt"

restore
diff -r "$BK/src" "$PKG/src" >/dev/null && cmp -s "$BK/package.json" "$PKG/package.json" \
  && echo "restore check: src/ and package.json identical to backup" >>"$OUT" \
  || echo "restore check: DIFFERENCE after restore" >>"$OUT"
cat "$OUT"
