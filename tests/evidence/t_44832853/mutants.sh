#!/usr/bin/env bash
# t_44832853 mutants. Usage: bash mutants.sh <absolute-output-file>
# Each mutant edits apps/services/api/src, runs the new test file, restores src.
set -u
OUT="$1"
API="$(cd "$(dirname "$0")/../../../apps/services/api" && pwd)"
BK="${TMPDIR:-/tmp}/t44832853-src-$$"
cd "$API"
cp -r src "$BK"
: > "$OUT"

run() {
  local name="$1"; shift
  "$@"
  echo "=== $name" >> "$OUT"
  git diff --stat -- src >> "$OUT"
  if npx vitest run tests/jwt-secret-startup.test.ts > "$BK.log" 2>&1; then
    echo "RESULT: SURVIVED" >> "$OUT"
  else
    echo "RESULT: KILLED" >> "$OUT"
  fi
  grep -E "Tests +[0-9]" "$BK.log" >> "$OUT"
  grep -E "^ +×" "$BK.log" >> "$OUT"
  cp "$BK/server.ts" src/server.ts
  cp "$BK/auth/jwt.ts" src/auth/jwt.ts
}

# M1 (card AC3 mutant): remove the startup check.
run "M1 remove getJwtSecret() startup call" sed -i '/^  getJwtSecret();$/d' src/server.ts
# M2: the check only rejects an absent variable, an empty one passes.
run "M2 empty JWT_SECRET accepted" sed -i 's/^  getJwtSecret();$/  if (process.env.JWT_SECRET === undefined) getJwtSecret();/' src/server.ts
# M3: the dev fallback is removed (throws outside production too).
run "M3 no dev fallback" sed -i "s/^  if (process.env.NODE_ENV === 'production') {$/  if (true) {/" src/auth/jwt.ts
# M4: the check is moved after the server is built and only logged (no refusal).
run "M4 check swallowed" sed -i 's/^  getJwtSecret();$/  try { getJwtSecret(); } catch { \/* ignored *\/ }/' src/server.ts

diff -r "$BK" src >> "$OUT" && echo "src restored: identical to backup" >> "$OUT"
