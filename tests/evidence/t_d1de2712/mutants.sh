#!/usr/bin/env bash
# t_d1de2712 — mutants and timeout checks for the lockout test of
# apps/services/api/tests/auth/change-password.test.ts.
# Usage: bash <this script> ABSOLUTE_OUTPUT_FILE   (run from anywhere)
#
#   M1  lock never written    : verify-proof computes lockedUntil = null
#   M2  lock never honoured   : verify-proof skips the locked_until > now check
#   T1  budget is per-test    : the lockout test sleeps 6 s first  → must PASS (15 s budget)
#   T2  global stays at 5 s   : the next test sleeps 6 s first      → must FAIL (timed out in 5000ms)
#
# Each case backs up the edited file to a unique dir, applies a sed, runs
# vitest on the change-password file, restores, and checks the restore with cmp.
set -u
OUT="$1"
API=/home/sap/.hermes/kanban/workspaces/t_d1de2712/repo/apps/services/api
BK="${TMPDIR:-/tmp}/t_d1de2712-mut-$$"
mkdir -p "$BK"
cd "$API"
VP=src/auth/verify-proof.ts
TF=tests/auth/change-password.test.ts
LOCK_TITLE='wrong change attempts lock the account'
: > "$OUT"

run_case() { # id file sed-expr vitest-filter expectation
  local id="$1" f="$2" expr="$3" filter="$4" expect="$5"
  cp "$f" "$BK/$id.orig"
  sed -i "$expr" "$f"
  if cmp -s "$f" "$BK/$id.orig"; then echo "$id: SED DID NOT APPLY" | tee -a "$OUT"; return; fi
  {
    echo "=== $id ($expect) ==="
    diff "$BK/$id.orig" "$f"
    npx vitest run "$TF" -t "$filter" 2>&1 | grep -aE 'Tests |✓|×|timed out|AssertionError|expected' | head -12
    echo "exit=${PIPESTATUS[0]}"
  } >> "$OUT" 2>&1
  cp "$BK/$id.orig" "$f"
  cmp -s "$f" "$BK/$id.orig" && echo "$id restored" >> "$OUT"
}

run_case M1 "$VP" 's/const lockedUntil = failedAttempts >= MAX_FAILED_ATTEMPTS ? new Date(nowMs + LOCKOUT_DURATION_MS) : null;/const lockedUntil = null;/' "$LOCK_TITLE" 'must be RED'
run_case M2 "$VP" 's/if (user \&\& lockedUntilMs > nowMs) {/if (false \&\& user \&\& lockedUntilMs > nowMs) {/' "$LOCK_TITLE" 'must be RED'
# T1: first line of the lockout test body.
run_case T1 "$TF" "/wrong change attempts lock the account: then even/{n;s/^    const a = await freshAccount();/    await new Promise((r) => setTimeout(r, 6000)); const a = await freshAccount();/}" "$LOCK_TITLE" 'must PASS: 15 s per-test budget'
# T2: first line of the following test (default 5 s budget).
run_case T2 "$TF" "/share ONE counter: 4 wrong unlocks/{n;s/^    const a = await freshAccount();/    await new Promise((r) => setTimeout(r, 6000)); const a = await freshAccount();/}" 'share ONE counter' 'must FAIL: default 5 s budget unchanged'

git -C "$API" status --porcelain -- src >> "$OUT"
echo "src clean if no line above this one starts with ' M src'" >> "$OUT"
