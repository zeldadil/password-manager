#!/usr/bin/env bash
# QA t_453ff67f round 2 — per specifier: eslint on the probe file alone (ADR-013 errors counted),
# tsc -p tsconfig.app.json, vite build with the probe imported from main.tsx, and the dist marker
# 'Hash length is too large' (a literal of argon2@0.45.1/argon2.cjs).
# Usage: qa453r2-bypass.sh <repo>/apps/web <outdir> <cases-file>
# cases-file: one case per line: TAG<TAB>TS source (\n written as literal \n)
set -uo pipefail
WEB="$1"; OUT="$2"; CASES="$3"; mkdir -p "$OUT"
cd "$WEB"
cp src/main.tsx "$OUT/main.tsx.orig"
: > "$OUT/summary.txt"
while IFS=$'\t' read -r tag body; do
  [ -z "$tag" ] && continue
  printf '%b\n' "$body" > src/qaBypass.tmp.ts
  cp "$OUT/main.tsx.orig" src/main.tsx
  printf "import * as qaB from './qaBypass.tmp'\nObject.assign(globalThis, { __qa: qaB })\n" >> src/main.tsx
  npx eslint src/qaBypass.tmp.ts > "$OUT/$tag.eslint.txt" 2>&1; le=$?
  adr=$(grep -c "ADR-013" "$OUT/$tag.eslint.txt")
  npx tsc -p tsconfig.app.json --noEmit > "$OUT/$tag.tsc.txt" 2>&1; te=$?
  rm -rf dist
  npx vite build --logLevel warn > "$OUT/$tag.vite.txt" 2>&1; ve=$?
  if [ -d dist ]; then h1=$(grep -rl "Hash length is too large" dist | wc -l); else h1=NA; fi
  echo "$tag eslint_exit=$le adr013_errors=$adr tsc_exit=$te vite_exit=$ve dist_argon2cjs_files=$h1 :: $(head -c 120 src/qaBypass.tmp.ts | tr '\n' ' ')" | tee -a "$OUT/summary.txt"
done < "$CASES"
cp "$OUT/main.tsx.orig" src/main.tsx
rm -f src/qaBypass.tmp.ts
rm -rf dist
cd "$WEB/../.."
git status --porcelain > "$OUT/status.txt"
echo "porcelain-lines=$(wc -l < "$OUT/status.txt")" | tee -a "$OUT/summary.txt"
