#!/usr/bin/env bash
# t_25ca2862 — mutants for the test-DB synchronous=OFF change.
# Usage: bash <this script> ABSOLUTE_OUTPUT_FILE   (run from anywhere)
#
#   G1  production sets synchronous=OFF   : src/db.ts createDb() adds the pragma
#                                           → guard test MUST be RED (static scan + runtime)
#   G2  helper forgets the pragma         : test-sqlite.ts drops synchronous=OFF
#                                           → guard test MUST be RED
#   G3  migration setup bypasses helper   : test-server.ts opens the setup connection
#                                           without openTestSqlite → guard test MUST be RED
#   M1  lock never written                : verify-proof computes lockedUntil = null
#                                           → lockout test MUST be RED (t_d1de2712 mutant)
#   M2  lock never honoured               : verify-proof skips the locked_until > now check
#                                           → lockout test MUST be RED (t_d1de2712 mutant)
#   T2  lockout test now on the global 5 s: a 6 s sleep in the lockout test
#                                           → MUST time out at 5000 ms (per-test 15 s removed)
#
# Each case backs up the edited file to a unique dir, applies a sed, runs
# vitest on the relevant file, restores, and checks the restore with cmp.
set -u
OUT="$1"
HERE="$(cd "$(dirname "$0")" && pwd)"
API="$(cd "$HERE/../../../apps/services/api" && pwd)"
BK="${TMPDIR:-/tmp}/t_25ca2862-mut-$$"
mkdir -p "$BK"
cd "$API"
GUARD=tests/test-db-pragmas.test.ts
CP=tests/auth/change-password.test.ts
LOCK_TITLE='wrong change attempts lock the account'
: > "$OUT"

run_case() { # id file sed-expr test-file vitest-filter expectation
  local id="$1" f="$2" expr="$3" tf="$4" filter="$5" expect="$6"
  cp "$f" "$BK/$id.orig"
  sed -i "$expr" "$f"
  if cmp -s "$f" "$BK/$id.orig"; then echo "$id: SED DID NOT APPLY" | tee -a "$OUT"; return; fi
  {
    echo "=== $id ($expect) ==="
    diff "$BK/$id.orig" "$f"
    npx vitest run "$tf" -t "$filter" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | grep -aE 'Tests |✓|×|FAIL|timed out|AssertionError|expected' | head -14
    echo "exit=${PIPESTATUS[0]}"
  } >> "$OUT" 2>&1
  cp "$BK/$id.orig" "$f"
  cmp -s "$f" "$BK/$id.orig" && echo "$id restored" >> "$OUT"
}

run_case G1 src/db.ts "s/^  client.exec(\`PRAGMA foreign_keys = ON;\`);/  client.exec(\`PRAGMA foreign_keys = ON;\`);\n  client.exec('PRAGMA synchronous = OFF;');/" "$GUARD" '' 'must be RED'
run_case G2 tests/helpers/test-sqlite.ts "/sql.exec('PRAGMA synchronous = OFF;');/d" "$GUARD" '' 'must be RED'
run_case G3 tests/helpers/test-server.ts "s/^  const setup = openTestSqlite(dbPath);/  const setup = drizzle(dbPath).\$client;/" "$GUARD" '' 'must be RED'
run_case M1 src/auth/verify-proof.ts 's/const lockedUntil = failedAttempts >= MAX_FAILED_ATTEMPTS ? new Date(nowMs + LOCKOUT_DURATION_MS) : null;/const lockedUntil = null;/' "$CP" "$LOCK_TITLE" 'must be RED'
run_case M2 src/auth/verify-proof.ts 's/if (user \&\& lockedUntilMs > nowMs) {/if (false \&\& user \&\& lockedUntilMs > nowMs) {/' "$CP" "$LOCK_TITLE" 'must be RED'
run_case T2 "$CP" "/wrong change attempts lock the account: then even/{n;s/^    const a = await freshAccount();/    await new Promise((r) => setTimeout(r, 6000)); const a = await freshAccount();/}" "$CP" "$LOCK_TITLE" 'must FAIL: lockout test is back on the global 5 s budget'

git -C "$API" status --porcelain -- src tests/helpers "$CP" >> "$OUT"
echo "tree clean if no line above this one starts with ' M '" >> "$OUT"
