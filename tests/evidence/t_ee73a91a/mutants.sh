#!/usr/bin/env bash
# BE-OPB-5 (t_ee73a91a) — mutation check for POST /auth/unlock (pm-v1).
# Each mutant edits one source file with sed, runs the four unlock suites, and
# restores the file from a backup. A mutant is KILLED when vitest exits non-zero.
# Run from the repo root: bash tests/evidence/t_ee73a91a/mutants.sh
set -u
API=apps/services/api
cd "$API" || exit 2
BK=$(mktemp -d)
cp src/auth/unlock.ts src/auth/unlock-body.ts "$BK/"

restore() { cp "$BK/unlock.ts" "$BK/unlock-body.ts" src/auth/; }
trap restore EXIT

SUITES="tests/auth/unlock.test.ts tests/auth/wrong-password.test.ts tests/auth/unlock-security.test.ts tests/auth/unlock-body.unit.test.ts"

run() {
  local name="$1" file="$2" expr="$3"
  restore
  sed -i "$expr" "$file"
  if cmp -s "$file" "$BK/$(basename "$file")"; then
    echo "NOT-APPLIED  $name"; return
  fi
  # shellcheck disable=SC2086
  if npx vitest run $SUITES >/dev/null 2>&1; then
    echo "SURVIVED     $name"
  else
    echo "KILLED       $name"
  fi
}

U=src/auth/unlock.ts
B=src/auth/unlock-body.ts
run "M1 no lockout check (step 2 skipped)"        $U 's/if (user \&\& lockedUntilMs > nowMs) {/if (false) {/'
run "M2 unknown account: no HMAC, no compare"    $U 's|// 1. Lookup.|// 1. Lookup.\n    if (identifier.length > 0 \&\& !tx.select().from(users).where(identifierMatch(identifier)).all().length) return { ok: false } as const;|'
run "M3 Buffer.equals instead of timingSafeEqual" $U 's/target.length === candidate.length \&\& timingSafeEqual(candidate, target)/target.equals(candidate)/'
run "M4 threshold 6 instead of 5"                $U 's/export const MAX_FAILED_ATTEMPTS = 5;/export const MAX_FAILED_ATTEMPTS = 6;/'
run "M5 lockout 10 min instead of 15"            $U 's/export const LOCKOUT_DURATION_MS = 15 \* 60 \* 1000;/export const LOCKOUT_DURATION_MS = 10 * 60 * 1000;/'
run "M6 expired lockout does not reset counter"  $U 's/const previousFailures = lockoutExpired ? 0 : (user.failedAttempts ?? 0);/const previousFailures = user.failedAttempts ?? 0;/'
run "M7 success does not reset counter"          $U 's/.set({ failedAttempts: 0, lockedUntil: null, updatedAt: now })/.set({ updatedAt: now })/'
run "M8 401 body gains a message field"          $U "s/return reply.code(401).send({ error: INVALID_CREDENTIALS });/return reply.code(401).send({ error: 'Unauthorized', message: INVALID_CREDENTIALS });/"
run "M9 HMAC key = random for known accounts"    $U 's/const serverSalt = user ? user.serverSalt : randomBytes(SERVER_SALT_BYTES);/const serverSalt = randomBytes(SERVER_SALT_BYTES);/'
run "M10 unknown account: fixed (zero) salt"     $U 's/const serverSalt = user ? user.serverSalt : randomBytes(SERVER_SALT_BYTES);/const serverSalt = user ? user.serverSalt : Buffer.alloc(SERVER_SALT_BYTES);/'
run "M11 unknown account: fixed (zero) target"   $U 's/const target = user ? user.verifierHash : randomBytes(VERIFIER_HASH_BYTES);/const target = user ? user.verifierHash : Buffer.alloc(VERIFIER_HASH_BYTES);/'
run "M12 wrapped key fields swapped (iv/tag)"    $U 's/vaultKeyIv: b64(outcome.vaultKeyIv),/vaultKeyIv: b64(outcome.vaultKeyTag),/'
run "M13 wrong attempts while locked are counted" $U 's/if (user \&\& lockedUntilMs > nowMs) {/if (user \&\& lockedUntilMs > nowMs) { tx.update(users).set({ failedAttempts: (user.failedAttempts ?? 0) + 1 }).where(eq(users.id, user.id)).run();/'
run "M14 authProof logged"                       $U "s/const { identifier, authProof } = result.value;/const { identifier, authProof } = result.value; request.log.info({ proof: authProof.toString('base64') }, 'unlock');/"
run "M15 identifier not normalized"              $B 's/const identifier = normalizeIdentifier(raw.identifier);/const identifier = raw.identifier;/'
run "M16 authProof size not enforced"            $B 's/if (authProof.length !== UNLOCK_AUTH_PROOF_BYTES) {/if (false) {/'
run "M17 masterPassword field accepted"          $B 's/export const FORBIDDEN_UNLOCK_FIELDS: readonly string\[\] = \[...FORBIDDEN_REGISTER_FIELDS\];/export const FORBIDDEN_UNLOCK_FIELDS: readonly string[] = [];/; s/export const ALLOWED_UNLOCK_FIELDS: readonly string\[\] = \[.identifier., .authProof.\];/export const ALLOWED_UNLOCK_FIELDS: readonly string[] = ["identifier", "authProof", "masterPassword", "password"];/'
run "M18 lenient base64 (Buffer.from)"           $B "s/const authProof = decodeStrictBase64(raw.authProof);/const authProof = typeof raw.authProof === 'string' \&\& raw.authProof ? Buffer.from(raw.authProof, 'base64') : null;/"

restore
trap - EXIT
for f in unlock.ts unlock-body.ts; do
  cmp -s "src/auth/$f" "$BK/$f" && echo "restored     src/auth/$f" || echo "NOT RESTORED src/auth/$f"
done
rm -rf "$BK"
