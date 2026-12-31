#!/bin/bash
# QA mutation harness for t_44832853 (PR #245). Applies one mutant at a time with a
# python replace (exact-match, asserted), runs the whole api suite, records counts, restores.
set -u
ROOT=/home/sap/.hermes/profiles/qa/cache/scratch/qa-t44832853
API=$ROOT/r1/apps/services/api
OUT=$ROOT/out
mkdir -p "$OUT"
cd "$API"
run() { # id file
  local id=$1 file=$2
  npx vitest run > "$OUT/$id.raw.txt" 2>&1
  local rc=$?
  sed -E 's/\x1b\[[0-9;]*m//g; s/\r$//' "$OUT/$id.raw.txt" > "$OUT/$id.txt"
  rm -f "$OUT/$id.raw.txt"
  local summ; summ=$(grep -E '^ +Tests ' "$OUT/$id.txt" | tail -1)
  local timeouts; timeouts=$(grep -c 'timed out' "$OUT/$id.txt")
  local failed; failed=$(grep -E '^ +(×|FAIL) ' "$OUT/$id.txt" | grep -v '^ *FAIL  *tests/.*>.*' | sed 's/^ *//' | sort -u | head -20)
  echo "== $id rc=$rc timeouts=$timeouts :: $summ"
  echo "$failed" | sed 's/^/   /'
  git -C "$API" checkout -q -- src tests
  if [ -n "$(git -C "$API" status --porcelain -- src tests)" ]; then echo "RESTORE FAILED"; exit 9; fi
}
mutate() { # id file old new
  python3 "$ROOT/rep.py" "$2" "$3" "$4" || { echo "== $1 SED DID NOT APPLY"; return 1; }
}

echo "### control (merged head, no mutation)"
run M0_control x

M() { local id=$1; shift; if mutate "$id" "$@"; then run "$id" "$1"; fi; }

M M1_check_removed src/server.ts '  getJwtSecret();
' ''
M M2_empty_accepted src/auth/jwt.ts '  if (secret) return secret;' '  if (secret !== undefined) return secret;'
M M3_no_dev_fallback src/auth/jwt.ts "  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET must be set in production');
  }
  return DEV_JWT_SECRET_FALLBACK;" "  throw new Error('JWT_SECRET must be set in production');"
M M4_error_swallowed src/server.ts '  getJwtSecret();
' '  try { getJwtSecret(); } catch { /* swallowed */ }
'
M M5_prod_always_refused src/server.ts '  getJwtSecret();
' "  getJwtSecret();
  if (process.env.NODE_ENV === 'production') throw new Error('JWT_SECRET must be set in production');
"
# M6: move the check out of createServer into main(), AFTER listen() but before the
# 'listening at' log line -> entry point still exits 1 without printing listening.
if mutate M6_after_listen src/server.ts '  getJwtSecret();
' ''; then
  if python3 "$ROOT/rep.py" src/index.ts "  const address = await server.listen({
    port: config.port,
    host: config.host,
  });" "  const address = await server.listen({
    port: config.port,
    host: config.host,
  });
  (await import('./auth/jwt')).getJwtSecret();"; then run M6_after_listen x; else echo "== M6 index SED DID NOT APPLY"; git checkout -q -- src; fi
fi
M M7_exit_code_0 src/index.ts '    process.exit(1);' '    process.exit(0);'
M M8_prefix_changed src/index.ts '[api] startup refused: ${' '[api] startup failed: ${'
