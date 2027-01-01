#!/usr/bin/env bash
# QA (t_b2f8021e review) — extra mutants not in the implementer's list.
# Run from apps/services/api: bash qa-mutants.sh <abs-out>
set -u
OUT="${1:?abs out}"
BK="$(mktemp -d "${TMPDIR:-/tmp}/qa-mut-XXXX")"
cp -r src "$BK/src"; cp -r migrations "$BK/migrations"
TESTS="tests/auth/refresh-reuse.test.ts tests/auth/refresh.test.ts tests/auth/security.test.ts tests/auth/fullflow.integration.test.ts tests/auth/lock.test.ts"
restore() { rm -rf src migrations; cp -r "$BK/src" src; cp -r "$BK/migrations" migrations; }
run() {
  local name="$1" file="$2" expr="$3"
  perl -0pi -e "$expr" "$file"
  if cmp -s "$file" "$BK/$file"; then echo "$name  INVALID (edit did not apply)" | tee -a "$OUT"; restore; return; fi
  local log="$BK/$name.log"
  if npx vitest run $TESTS >"$log" 2>&1; then
    # survivor on the focused suites: grade on the full api suite
    if npx vitest run >"$log.full" 2>&1; then
      echo "$name  SURVIVED (focused + full suite green)" | tee -a "$OUT"
    else
      echo "$name  KILLED-FULL ($(sed 's/\x1b\[[0-9;]*m//g' "$log.full" | grep -E '^\s+Tests ' | head -1 | sed 's/^ *//')) failing: $(sed 's/\x1b\[[0-9;]*m//g' "$log.full" | grep -E '^ FAIL ' | sort -u | head -5 | tr '\n' ';')" | tee -a "$OUT"
    fi
  else
    echo "$name  KILLED ($(sed 's/\x1b\[[0-9;]*m//g' "$log" | grep -E '^\s+Tests ' | head -1 | sed 's/^ *//')) by: $(sed 's/\x1b\[[0-9;]*m//g' "$log" | grep -E '^\s+×' | head -4 | sed 's/^ *//' | tr '\n' ';')" | tee -a "$OUT"
  fi
  restore
}
echo "# qa mutants $(date -u +%FT%TZ) HEAD $(git rev-parse HEAD)" > "$OUT"
if npx vitest run $TESTS >"$BK/control.log" 2>&1; then
  echo "CONTROL GREEN ($(sed 's/\x1b\[[0-9;]*m//g' "$BK/control.log" | grep -E '^\s+Tests ' | head -1 | sed 's/^ *//'))" | tee -a "$OUT"
else echo "CONTROL RED" | tee -a "$OUT"; exit 1; fi
R=src/auth/refresh.ts; S=src/auth/session-revoke.ts
run Q01-revoke-with-replayed-hash $R 's/revokeSession\(tx, family, now\);/revokeSession(tx, { id: family.id, refreshTokenHash: tokenHash }, now);/'
run Q02-event-wrong-sessionId    $R 's/sessionId: outcome\.sessionId/sessionId: "x"/'
run Q03-event-no-ip              $R 's/, ip: request\.ip \}/ }/'
run Q04-rotation-row-unbound     $R 's/userId: session\.userId,\n\s+sessionId: session\.id,/userId: session.userId,/'
run Q05-rotation-old-not-revoked $R 's/tx\.update\(refreshTokens\)\n\s+\.set\(\{ revokedAt: now, updatedAt: now \}\)\n\s+\.where\(eq\(refreshTokens\.tokenHash, tokenHash\)\)\n\s+\.run\(\);//'
run Q06-replay-revokes-all-sessions $R 's/(revokeSession\(tx, family, now\);)/$1 tx.update(sessions).set({ deletedAt: now, updatedAt: now }).where(isNull(sessions.deletedAt)).run();/'
run Q07-revoke-deletes-current-row $S 's/\.where\(and\(eq\(refreshTokens\.sessionId, sessionId\), ne\(refreshTokens\.tokenHash, currentHash\)\)\)/.where(eq(refreshTokens.sessionId, sessionId))/'
run Q08-replay-lookup-requires-unrevoked-row $R 's/\.where\(and\(eq\(refreshTokens\.tokenHash, tokenHash\), isNull\(sessions\.deletedAt\)\)\)/.where(and(eq(refreshTokens.tokenHash, tokenHash), isNull(sessions.deletedAt), isNull(refreshTokens.revokedAt)))/'
run Q09-no-immediate             $R 's/\{ behavior: \x27immediate\x27 \}/{ behavior: \x27deferred\x27 }/'
run Q10-purge-after-lookup       $R 's/\n\s+purgeEndedSessionRecords\(tx, now, config\.autoLockTimeoutMs\);\n/\n/; s/(\n\s+return \{ kind: \x27invalid\x27 \};)/\n        purgeEndedSessionRecords(tx, now, config.autoLockTimeoutMs);$1/'
if diff -r src "$BK/src" >/dev/null && diff -r migrations "$BK/migrations" >/dev/null; then echo "RESTORED ok" | tee -a "$OUT"; else echo "RESTORE FAILED" | tee -a "$OUT"; fi
