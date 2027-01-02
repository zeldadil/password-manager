#!/usr/bin/env bash
# t_cc710d48 mutant: put the native argon2 back into `dependencies` (the
# pre-change state) and check that the devDependency guard in
# packages/crypto/tests/server-barrel-surface.test.ts fails; then restore.
# Usage: bash tests/evidence/t_cc710d48/mutant-deps.sh <absolute-output-file>
set -u
out="$1"
cd "$(dirname "$0")/../../../packages/crypto"
bak="${TMPDIR:-/tmp}/t_cc710d48-pkg-$$.json"
cp package.json "$bak"
sed -i 's/"argon2-browser": "1.18.0"/"argon2": "^0.45.1",\n    "argon2-browser": "1.18.0"/' package.json
sed -i '/"@types\/node"/{n;/"argon2": "\^0.45.1",/d}' package.json
{
  echo "== mutant M1: argon2 moved back to dependencies =="
  grep -n -A4 '"dependencies"' package.json
  npx vitest run tests/server-barrel-surface.test.ts -t 'devDependency only' 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | grep -E 'Tests |FAIL|AssertionError|expected' | head -8
} > "$out" 2>&1
cp "$bak" package.json
if git diff --quiet -- package.json; then echo "restored: package.json identical to the index" >> "$out"; else echo "RESTORE MISMATCH" >> "$out"; fi
{
  echo "== control (restored) =="
  npx vitest run tests/server-barrel-surface.test.ts 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | grep -E 'Tests '
} >> "$out" 2>&1
