#!/usr/bin/env bash
# BE-OPB-6 (t_b3c518e5) — mutation run for the change-password / token_gen code.
#
# Each mutant: back up the file, apply ONE sed edit, check the edit landed,
# run the relevant suites, restore from the backup. A mutant is KILLED when
# vitest exits non-zero. Run from the repo root:
#   bash tests/evidence/t_b3c518e5/mutants.sh
# Output: one KILLED/SURVIVED line per mutant (see mutants-output.txt).
set -u
cd "$(dirname "$0")/../../../apps/services/api" || exit 2
BK="$(mktemp -d)"
TESTS="tests/auth/change-password.test.ts tests/auth/change-password-security.test.ts tests/auth/token-gen.test.ts tests/auth/token-gen.unit.test.ts"

run_mutant() {
  local id="$1" file="$2" expr="$3" desc="$4"
  cp "$file" "$BK/orig"
  sed -i -E "$expr" "$file"
  if cmp -s "$file" "$BK/orig"; then
    echo "$id NOT-APPLIED ($desc)"
    return
  fi
  if npx vitest run $TESTS > "$BK/$id.log" 2>&1; then
    echo "$id SURVIVED — $desc"
  else
    echo "$id KILLED   — $desc ($(grep -cE '^ +×' "$BK/$id.log") failing tests)"
  fi
  cp "$BK/orig" "$file"
}

CP=src/auth/change-password.ts
JWT=src/auth/jwt.ts
RF=src/auth/refresh.ts
UL=src/auth/unlock.ts

run_mutant M1  $CP  's/^( +)tokenGen: sql`\$\{users.tokenGen\} \+ 1`,/\1\/\/ mutant: no token_gen increment/' 'change-password does not increment token_gen'
run_mutant M2  $JWT 's/if \(currentTokenGen\(decoded.userId\) !== decoded.tokenGen\)/if (false)/' 'verifyJwtAuth skips the token_gen check'
run_mutant M3  $JWT 's/currentTokenGen\(decoded.userId\) !== decoded.tokenGen/(currentTokenGen(decoded.userId) ?? 0) > decoded.tokenGen/' 'verifyJwtAuth uses < instead of strict equality (accepts a token_gen ahead)'
run_mutant M4  $RF  's/if \(tokenGen === null \|\| refreshTokenGen\(refreshToken\) !== tokenGen\)/if (false)/' 'refresh skips the token_gen check'
run_mutant M5  $JWT 's/if \(!isTokenGen\(payload.token_gen\)\) throw/if (false) throw/' 'verifyAccessToken accepts a token without token_gen'
run_mutant M6  $CP  's/const serverSalt = randomBytes\(SERVER_SALT_BYTES\);/const serverSalt = user.serverSalt;/' 'server salt not rotated'
run_mutant M7  $CP  's/^( +)\.\.\.replacement,/\1vaultKeyEncrypted: replacement.vaultKeyEncrypted, vaultKeyIv: replacement.vaultKeyIv, vaultKeyTag: replacement.vaultKeyTag,/' 'verifier_secret not replaced'
run_mutant M8  $CP  "s/createHmac\('sha256', serverSalt\).update\(newAuthProof\).digest\(\)/Buffer.from(newAuthProof)/" 'newAuthProof stored instead of its HMAC'
run_mutant M9  $CP  's/^( +)\.\.\.replacement,/\1...replacement, vaultKeyIv: Buffer.alloc(12), vaultKeyTag: Buffer.alloc(16),/' 'vault key IV/tag not replaced by the received values'
run_mutant M10 $UL  's/signAccessToken\(userId, getJwtSecret\(\), ACCESS_TOKEN_TTL_SEC, sessionId, tokenGen\)/signAccessToken(userId, getJwtSecret(), ACCESS_TOKEN_TTL_SEC, sessionId, 0)/' 'unlock signs with token_gen 0'
run_mutant M11 $UL  's/generateRefreshToken\(tokenGen\)/generateRefreshToken(0)/' 'unlock issues refresh tokens with token_gen 0'
run_mutant M12 $CP  's/if \(!outcome.ok\) return \{ ok: false \} as const;/if (!outcome.ok \&\& !identifier) return { ok: false } as const;/' 'old-proof failure does not stop the change'
run_mutant M13 $CP  's/^( +)failedAttempts: 0,$/\1failedAttempts: 3,/' 'counter not reset by the B §4 UPDATE'
run_mutant M14 $CP  's/^( +)lockedUntil: null,$/\1lockedUntil: new Date(nowMs + 60000),/' 'locked_until not cleared by the B §4 UPDATE'
run_mutant M15 $CP  's/^( +)delete body.newAuthProof;$/\1\/\/ mutant: wire copy of newAuthProof kept/' 'wire copy of newAuthProof kept on request.body'
run_mutant M16 $CP  's/return db.transaction\(\(tx\) => \{/return ((tx: typeof db) => {/; s/^    \}\);$/    })(db);/' 'no transaction: verification and B §4 UPDATE autocommit separately'

rm -rf "$BK"
