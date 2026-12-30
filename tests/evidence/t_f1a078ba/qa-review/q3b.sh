#!/usr/bin/env bash
# Q3b: "username match wins" mutant — proves the rewritten legacy-row squat pins
# (prelogin.test.ts / unlock.test.ts) still set up a real squatter on the PR tree,
# and compares with master.
set -u
D="$(cd "$(dirname "$0")" && pwd)"
OUT="$D/out/07-q3b-username-wins.txt"
: > "$OUT"
for tree in "$D/m1" "$D/r1"; do
  cd "$tree/apps/services/api" || exit 2
  cp src/auth/prelogin.ts "$D/prelogin.bak"
  sed -i 's/return rows.find((row) => row.email === identifier) ?? rows\[0\];/return rows.find((row) => row.email !== identifier) ?? rows[0];/' src/auth/prelogin.ts
  if cmp -s "$D/prelogin.bak" src/auth/prelogin.ts; then echo "$tree NOT APPLIED" >> "$OUT"; continue; fi
  echo "== $(git rev-parse --short HEAD) $tree mutant Q3b (-t t_b14f6627)" >> "$OUT"
  npx vitest run tests/auth/prelogin.test.ts tests/auth/unlock.test.ts -t 't_b14f6627' 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g' | grep -E '^ +(Tests|Test Files) |^ FAIL ' | head -20 >> "$OUT"
  cp "$D/prelogin.bak" src/auth/prelogin.ts
  git status --porcelain -- src >> "$OUT"
done
