#!/usr/bin/env bash
# Unit-level mutants for t_41f1c1ec (ADR-015). Each mutant: back up src/ to a
# unique dir, apply one sed, run the ops test files, record KILLED/SURVIVED,
# restore. Usage: bash unit-mutants.sh <absolute output file>
set -uo pipefail
OUT=${1:?absolute output file}
API=$(cd "$(dirname "$0")/../../../apps/services/api" && pwd)
cd "$API"
BK="${TMPDIR:-/tmp}/t41-src-$$"
cp -r src "$BK"
TESTS="tests/ops-archive.unit.test.ts tests/ops-pre-migration.test.ts tests/ops-backup-restore.test.ts"
: >"$OUT"

run() { # $1 id, $2 file, $3 sed expression, $4 description
	cp "$BK/${2#src/}" "$2"
	sed -i "$3" "$2"
	if cmp -s "$BK/${2#src/}" "$2"; then
		echo "$1 NOT-APPLIED ($4)" | tee -a "$OUT"
		return
	fi
	if npx vitest run $TESTS >/dev/null 2>&1; then
		echo "$1 SURVIVED  $4" | tee -a "$OUT"
	else
		echo "$1 KILLED    $4" | tee -a "$OUT"
	fi
	cp "$BK/${2#src/}" "$2"
}

run U1 src/ops/restore.ts 's/const purged = purgeSessions(clear);/const purged = { sessions: 0, refreshTokens: 0 };/' 'restore does not purge sessions (§6)'
run U2 src/ops/restore.ts 's/if (actual !== opts.expectSha256) {/if (false) {/' 'restore skips the recorded SHA-256 check (§3)'
run U3 src/ops/restore.ts "s/=== 'newer') {/=== 'never') {/" 'restore accepts a newer schema (§7)'
run U4 src/migrate.ts "s/if (state === 'newer') {/if (false) {/" 'migration runner accepts a newer schema (§7)'
run U5 src/ops/pre-migration.ts 's/7 \* 24 \* 60 \* 60 \* 1000/8 * 24 * 60 * 60 * 1000/' 'snapshot kept 8 days instead of 7 (§8)'
run U6 src/ops/backup.ts 's/^  expirePreMigrationSnapshots(opts.dbPath/  void (opts.dbPath); if (0) expirePreMigrationSnapshots(opts.dbPath/' 'backup job does not expire the snapshot (§8)'
run U7 src/ops/archive.ts 's/days.size < keepDaily/days.size <= keepDaily/' 'retention keeps one extra day (§4)'
run U8 src/ops/restore.ts 's/`${dbPath}-journal`, //' 'restore leaves the -journal in place (§5 step 6)'
run U9 src/migrate.ts "s/state === 'pending') {/state === 'never') {/" 'no pre-migration snapshot (§8)'
run U10 src/ops/pre-migration.ts 's/for (const p of \[...previous.snapshots, ...previous.records\]) removeIfExists(p);//' 'more than one snapshot kept (§8)'
run U11 src/ops/sqlite-file.ts 's/if (fk.length > 0) throw/if (fk.length > 99) throw/' 'foreign_key_check ignored (§1)'
run U12 src/ops/backup.ts 's/const pruned = selectArchivesToPrune(readdirSync(opts.backupDir), opts.keepDaily, opts.keepWeekly);/const pruned: string[] = [];/' 'retention never applied (§4)'
run U13 src/migrate.ts 's/if (withSnapshot \&\& onDisk) recordFirstStart/if (false) recordFirstStart/' 'first start never recorded (§8 expiry clock)'
run U14 src/ops/archive.ts 's/AGE-SECRET-KEY-/AGE-NOT-A-KEY-/' 'a pasted private key is not recognised'

# prove src/ is back to the original
diff -r "$BK" src >/dev/null && echo "src restored (diff clean)" | tee -a "$OUT" || echo "SRC NOT RESTORED" | tee -a "$OUT"
