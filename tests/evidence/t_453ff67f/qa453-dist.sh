#!/usr/bin/env bash
# QA t_453ff67f — dist-level proof: a lint-clean relative directory import ships Node argon2 code in the browser build.
set -uo pipefail
WEB="$1"; OUT="$2"; mkdir -p "$OUT"
cd "$WEB"
cp src/main.tsx "$OUT/main.tsx.orig"
run() {
  tag="$1"; body="$2"
  printf '%s\n' "$body" > src/qaBypass.tmp.ts
  cp "$OUT/main.tsx.orig" src/main.tsx
  printf "import * as qaB from './qaBypass.tmp'\n;(globalThis as any).__qa = qaB\n" >> src/main.tsx
  npx eslint src/qaBypass.tmp.ts src/main.tsx > "$OUT/$tag.eslint.txt" 2>&1; le=$?
  rm -rf dist
  npx vite build --logLevel warn > "$OUT/$tag.vite.txt" 2>&1; ve=$?
  h1=$(grep -rl "Hash length is too large" dist | wc -l)
  h2=$(grep -rl "build warnings: " dist | wc -l)
  echo "$tag eslint_exit=$le vite_exit=$ve dist_files_with['Hash length is too large' (argon2.cjs)]=$h1 dist_files_with['build warnings: ' (node-gyp-build)]=$h2" | tee -a "$OUT/dist-summary.txt"
}
run CONTROL_client "import * as m from '@password-manager/crypto/client'
export const qa = m"
run BYPASS_reldir "import * as m from '../../../packages/crypto'
export const qa = m"
run BYPASS_tpl "export const qa = () => import(\`@password-manager/crypto\`)"
run CAUGHT_root "import * as m from '@password-manager/crypto'
export const qa = m"
cp "$OUT/main.tsx.orig" src/main.tsx
rm -f src/qaBypass.tmp.ts
rm -rf dist
cd "$WEB/../.."; git status --porcelain > "$OUT/status.txt"; echo "porcelain-lines=$(wc -l < "$OUT/status.txt")" | tee -a "$OUT/dist-summary.txt"
