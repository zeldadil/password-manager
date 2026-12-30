#!/usr/bin/env bash
# Q3 control: does the "email match wins" precedence mutant survive the squat
# integration pins on master too (pre-existing), or only on the PR (regression)?
set -u
D="$(cd "$(dirname "$0")" && pwd)"
cd "$D/r1" || exit 2
git worktree add --detach "$D/m1" origin/master > /dev/null 2>&1 || true
cd "$D/m1" || exit 2
pnpm install --frozen-lockfile > /dev/null 2>&1; echo "install rc=$?"
cd apps/services/api
OUT="$D/out/06-q3-master-vs-pr.txt"
: > "$OUT"
echo "master tree: $(git rev-parse HEAD)" >> "$OUT"
for tree in "$D/m1" "$D/r1"; do
  cd "$tree/apps/services/api" || exit 2
  cp src/auth/prelogin.ts "$D/prelogin.bak"
  sed -i 's/return rows.find((row) => row.email === identifier) ?? rows\[0\];/return rows[0];/' src/auth/prelogin.ts
  if cmp -s "$D/prelogin.bak" src/auth/prelogin.ts; then echo "$tree NOT APPLIED" >> "$OUT"; continue; fi
  echo "== $tree mutant Q3 (prelogin.test.ts unlock.test.ts, -t t_b14f6627)" >> "$OUT"
  npx vitest run tests/auth/prelogin.test.ts tests/auth/unlock.test.ts -t 't_b14f6627' 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g' | grep -E '^ +(Tests|Test Files) |FAIL|✓|×' | head -20 >> "$OUT"
  cp "$D/prelogin.bak" src/auth/prelogin.ts
  git status --porcelain -- src >> "$OUT"
done
