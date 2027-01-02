#!/usr/bin/env bash
# Mutation run for t_b2f8021e (ADR-008 C §13, refresh token reuse detection).
# Usage: bash <this script> <absolute-output-file>   (run from apps/services/api)
# Each mutant: back up src + migrations to a unique dir, apply one perl edit,
# check the edit really changed a file, run the refresh/lock suites, restore.
set -u
OUT="${1:?absolute output path}"
API="$(pwd)"
BK="${TMPDIR:-/tmp}/t_b2f8021e-mut-$$"
mkdir -p "$BK"
cp -r src "$BK/src"
cp -r migrations "$BK/migrations"
TESTS="tests/auth/refresh-reuse.test.ts tests/auth/refresh.test.ts tests/auth/security.test.ts tests/auth/fullflow.integration.test.ts tests/auth/lock.test.ts"

restore() {
  cp -r "$BK/src/." src/
  cp -r "$BK/migrations/." migrations/
  cp "$BK/src/auth/refresh.ts" src/auth/refresh.ts
}

run() { # name file perl-expr
  local name="$1" file="$2" expr="$3"
  perl -0pi -e "$expr" "$file"
  if cmp -s "$file" "$BK/${file}"; then
    echo "$name  NOT-APPLIED (edit matched nothing)" | tee -a "$OUT"
    restore; return
  fi
  local log="${BK}/${name}.log"
  if npx vitest run $TESTS >"$log" 2>&1; then
    echo "$name  SURVIVED" | tee -a "$OUT"
  else
    local failed
    failed=$(sed 's/\x1b\[[0-9;]*m//g' "$log" | grep -E '^\s+Tests ' | head -1)
    echo "$name  KILLED  (${failed# })" | tee -a "$OUT"
  fi
  restore
}

{
  echo "# t_b2f8021e mutants — $(date -u +%FT%TZ) — HEAD $(git rev-parse --short HEAD)"
  echo "# suites: $TESTS"
} >"$OUT"

# Control: the unmutated tree must be green.
if npx vitest run $TESTS >"$BK/control.log" 2>&1; then
  echo "CONTROL  GREEN ($(sed 's/\x1b\[[0-9;]*m//g' "$BK/control.log" | grep -E '^\s+Tests ' | head -1 | sed 's/^ *//'))" | tee -a "$OUT"
else
  echo "CONTROL  RED — aborting" | tee -a "$OUT"; exit 1
fi

R=src/auth/refresh.ts
S=src/auth/session-revoke.ts
L=src/auth/lock.ts
U=src/auth/unlock.ts
M=migrations/0006_refresh_token_session.sql

run M01-skip-revocation        $R 's/\n\s+revokeSession\(tx, family, now\);//'
run M02-replay-revoked-body    $R 's/(\x27,\n\s+\);\n\s+return )invalidRefreshToken\(reply\);/${1}revokedOrExpired(reply);/'
run M03-no-event               $R 's/request\.log\.warn\(/(() => {})(/'
run M04-event-at-debug         $R 's/request\.log\.warn\(/request.log.debug(/'
run M05-event-logs-hash        $R 's/ip: request\.ip \}/ip: request.ip, tokenHash: hashRefreshToken(refreshToken) }/'
run M06-replay-lookup-ignores-ended-session $R 's/\.where\(and\(eq\(refreshTokens\.tokenHash, tokenHash\), isNull\(sessions\.deletedAt\)\)\)/.where(eq(refreshTokens.tokenHash, tokenHash))/'
run M07-refresh-no-purge       $R 's/\n\s+purgeEndedSessionRecords\(tx, now, config\.autoLockTimeoutMs\);//'
run M08-revoke-keeps-session   $S 's/\n\s+tx\.update\(sessions\)\.set\(\{ deletedAt: now, updatedAt: now \}\)[^\n]*//'
run M09-revoke-keeps-replaced  $S 's/\n\s+deleteReplacedRecords\(tx, session\.id, session\.refreshTokenHash\);//'
run M10-revoke-current-unrevoked $S 's/tx\.update\(refreshTokens\)\n\s+\.set\(\{ revokedAt: now, updatedAt: now \}\)\n\s+\.where\(eq\(refreshTokens\.tokenHash, session\.refreshTokenHash\)\)\n\s+\.run\(\);//'
run M11-purge-noop             $S 's/inArray\(refreshTokens\.sessionId, ended\)/inArray(refreshTokens.sessionId, [])/'
run M12-purge-deletes-current  $S 's/and\(inArray\(refreshTokens\.sessionId, ended\), notExists\(current\)\)/inArray(refreshTokens.sessionId, ended)/'
run M13-purge-no-idle          $S 's/, lt\(sessions\.lastUsedAt, idleBefore\)//'
run M14-purge-no-expired       $S 's/, lt\(sessions\.expiresAt, now\)//'
run M15-purge-no-deleted       $S 's/isNotNull\(sessions\.deletedAt\), //'
run M16-purge-idle-lte         $S 's/lt\(sessions\.lastUsedAt, idleBefore\)/lt(sessions.lastUsedAt, new Date(idleBefore.getTime() + 10000))/'
run M17-lock-old-path          $L 's/db\.transaction\(\(tx\) => revokeSession\(tx, session, now\)\);/db.transaction((tx) => { tx.update(sessions).set({ deletedAt: now, updatedAt: now }).where(eq(sessions.id, session.id)).run(); });/'
run M18-unlock-no-bind         $U 's/(userId,\n\s+)sessionId,\n(\s+tokenHash: refreshTokenHash)/${1}${2}/'
run M19-unlock-no-purge        $U 's/\n\s+purgeEndedSessionRecords\(tx, now, config\.autoLockTimeoutMs\);//'
run M20-migration-no-backfill  $M 's/WHERE `session_id` IS NULL;/WHERE 0;/'
run M21-migration-no-cascade   $M 's/ ON DELETE cascade//'

# M00: the pre-fix refresh.ts from origin/master (no reuse detection at all).
git show origin/master:apps/services/api/src/auth/refresh.ts > "$R"
if npx vitest run $TESTS >"$BK/M00.log" 2>&1; then
  echo "M00-master-refresh.ts  SURVIVED" | tee -a "$OUT"
else
  echo "M00-master-refresh.ts  KILLED  ($(sed 's/\x1b\[[0-9;]*m//g' "$BK/M00.log" | grep -E '^\s+Tests ' | head -1 | sed 's/^ *//'))" | tee -a "$OUT"
fi
restore

# Sanity: the tree is back to the unmutated copy.
if diff -r src "$BK/src" >/dev/null && diff -r migrations "$BK/migrations" >/dev/null; then
  echo "RESTORED  src/ and migrations/ identical to the pre-run copy" | tee -a "$OUT"
else
  echo "RESTORE FAILED" | tee -a "$OUT"; exit 1
fi
