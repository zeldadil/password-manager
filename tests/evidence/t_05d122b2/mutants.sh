#!/usr/bin/env bash
# t_05d122b2 mutation run (ADR-008 C §14). Usage: bash <this script> <api-dir> <absolute-output-file>
# Each mutant: back up src to a unique dir, apply one sed, run the three suites, restore, check restore.
set -uo pipefail
API=${1:?api dir}; OUT=${2:?absolute output file}
cd "$API" || exit 2
BK="${TMPDIR:-/tmp}/t05d-src-$$"
cp -r src "$BK"
SUITES="tests/auth/session-lifetime.test.ts tests/auto-lock-config-startup.test.ts tests/auth/rate-limit.unit.test.ts"
: > "$OUT"
echo "# t_05d122b2 mutants — $(git rev-parse --short HEAD) — $(date -u +%FT%TZ)" >> "$OUT"

run() { # id file sed-expr description
  local id=$1 file=$2 expr=$3 desc=$4
  sed -i "$expr" "$file"
  if diff -q "$file" "$BK/${file#src/}" >/dev/null; then
    echo "$id NOT-APPLIED ($desc)" >> "$OUT"
  else
    local log="${OUT%.txt}-$id-log.txt"
    npx vitest run $SUITES > "$log" 2>&1
    local rc=$?
    local summary; summary=$(sed 's/\x1b\[[0-9;]*m//g' "$log" | grep -E '^ +Tests ' | head -1 | sed 's/^ *//')
    if [ $rc -ne 0 ]; then echo "$id KILLED  ($desc) — $summary" >> "$OUT"; else echo "$id SURVIVED ($desc) — $summary" >> "$OUT"; fi
  fi
  cp "$BK/${file#src/}" "$file"
}

run M1  src/config.ts     's|return Math.ceil(autoLockTimeoutMs / 1000);|return 900;|'                         'accessTokenTtlSec() hard-codes 900 s (unlock + refresh)'
run M1u src/auth/unlock.ts 's|const ttlSec = accessTokenTtlSec();|const ttlSec = 900;|'                         'unlock only: TTL/expiresIn = 900'
run M1r src/auth/refresh.ts 's|const ttlSec = accessTokenTtlSec();|const ttlSec = 900;|'                        'refresh only: TTL/expiresIn = 900'
run M2  src/auth/jwt.ts   's|payload.exp < Math.floor(Date.now() / 1000)|payload.exp <= Math.floor(Date.now() / 1000)|' 'strict exp comparison'
run M3  src/schema.ts     "s|lastUsedAt: integer('last_used_at', { mode: 'timestamp' })|lastUsedAt: integer('last_used_at', { mode: 'timestamp_ms' })|" 'last_used_at stored in milliseconds'
run M4  src/config.ts     's|return Math.ceil(autoLockTimeoutMs / 1000);|return Math.floor(autoLockTimeoutMs / 1000);|' 'TTL rounded down'
run M5  src/config.ts     's|    throw new Error($|    return DEFAULT_AUTO_LOCK_TIMEOUT_MS; throw new Error(|' 'invalid value silently falls back to 15 min'
run M6  src/server.ts     's|^  loadAutoLockTimeoutMs();|  // loadAutoLockTimeoutMs();|'                          'createServer() does not load AUTO_LOCK_TIMEOUT_MS'
run M7  src/config.ts     's|MAX_AUTO_LOCK_TIMEOUT_MS = 60 \* 60 \* 1000|MAX_AUTO_LOCK_TIMEOUT_MS = 24 * 60 * 60 * 1000|' 'upper bound 24 h'
run M8  src/config.ts     's|MIN_AUTO_LOCK_TIMEOUT_MS = 60 \* 1000|MIN_AUTO_LOCK_TIMEOUT_MS = 1000|'                  'lower bound 1 s'
run M9  src/config.ts     's|/\^\[0-9\]+\$/.test(value) ? Number(value) : Number.NaN|parseInt(value, 10)|'         'parseInt parsing (accepts 300000abc, 3e5 → 3)'
run M10 src/config.ts     "s|if (value === '') return DEFAULT_AUTO_LOCK_TIMEOUT_MS;|if (raw === undefined) return DEFAULT_AUTO_LOCK_TIMEOUT_MS;|" 'empty value refused instead of default'
run M11 src/middleware/auth-guard.ts 's|inactivityMs > config.autoLockTimeoutMs|inactivityMs >= config.autoLockTimeoutMs|' 'idle check >= (session ends 1 ms early)'
run M12 src/auth/refresh.ts 's|now.getTime() - lastUsed.getTime() > config.autoLockTimeoutMs|now.getTime() - lastUsed.getTime() > config.autoLockTimeoutMs + 1000|' 'refresh idle check 1 s late'
# Review round 1 (qa comment on the card): Q1 ceil → round, Q11 the lock-status idle check.
run M13 src/config.ts     's|return Math.ceil(autoLockTimeoutMs / 1000);|return Math.round(autoLockTimeoutMs / 1000);|' 'TTL rounded to nearest (qa Q1)'
run M14 src/auth/lock.ts  's|inactivityMs > config.autoLockTimeoutMs|inactivityMs >= config.autoLockTimeoutMs|'    'GET /auth/status idle check >= (qa Q11)'

if diff -r src "$BK" >/dev/null; then echo "# src restored: identical to backup" >> "$OUT"; else echo "# src NOT restored" >> "$OUT"; fi
cat "$OUT"
