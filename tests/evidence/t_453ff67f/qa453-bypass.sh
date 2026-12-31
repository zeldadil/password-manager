#!/usr/bin/env bash
# QA t_453ff67f — classify each lint-silent specifier: does tsc + vite build resolve it, and does argon2 get pulled in?
set -uo pipefail
WEB="$1"; OUT="$2"; mkdir -p "$OUT"
cd "$WEB"
cp src/main.tsx "$OUT/main.tsx.orig"
SPECS=(
  "@password-manager/crypto/"
  "@password-manager/crypto/client/../index"
  "@password-manager/crypto/client/x"
  "@password-manager/crypto/kdf-params/../index"
  "../../../packages/crypto"
  "../../../packages/crypto/"
  "DYN:../../../packages/crypto"
  "TPL:@password-manager/crypto"
  "@password-manager/crypto/client"
)
i=0
for s in "${SPECS[@]}"; do
  i=$((i+1))
  case "$s" in
    DYN:*) body="export const qa = () => import('${s#DYN:}')" ;;
    TPL:*) body="export const qa = () => import(\`${s#TPL:}\`)" ;;
    *) body="import * as m from '$s'
export const qa = m" ;;
  esac
  printf '%s\n' "$body" > src/qaBypass.tmp.ts
  cp "$OUT/main.tsx.orig" src/main.tsx
  printf "import * as qaB from './qaBypass.tmp'\n;(globalThis as any).__qa = qaB\n" >> src/main.tsx
  npx eslint src/qaBypass.tmp.ts > "$OUT/c$i.eslint.txt" 2>&1; le=$?
  npx tsc -p tsconfig.app.json --noEmit > "$OUT/c$i.tsc.txt" 2>&1; te=$?
  rm -rf dist
  npx vite build --logLevel warn > "$OUT/c$i.vite.txt" 2>&1; ve=$?
  a2=$(grep -rl -E "node-gyp-build|argon2_napi|require\(\"argon2\"\)|from\"argon2\"|argon2\.node" dist 2>/dev/null | wc -l)
  idx=$(grep -rl "hashRaw\|argon2id" dist/assets 2>/dev/null | wc -l)
  echo "C$i spec=[$s] eslint_exit=$le tsc_exit=$te vite_exit=$ve dist_files_with_node_argon2_markers=$a2" | tee -a "$OUT/summary.txt"
  grep -m2 -E "error|Error" "$OUT/c$i.vite.txt" | cut -c1-220 | sed 's/^/    vite: /' | tee -a "$OUT/summary.txt"
  grep -m1 -E "error TS" "$OUT/c$i.tsc.txt" | cut -c1-220 | sed 's/^/    tsc: /' | tee -a "$OUT/summary.txt"
done
cp "$OUT/main.tsx.orig" src/main.tsx
rm -f src/qaBypass.tmp.ts
rm -rf dist
cd "$WEB/../.."; git status --porcelain | tee "$OUT/status.txt"; echo "porcelain-lines=$(wc -l < "$OUT/status.txt")"
