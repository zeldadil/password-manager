#!/usr/bin/env bash
# Round 2 mutants, t_41f1c1ec: QA review round 1 findings B1, R1, R3, R4, R11,
# R12 re-targeted at the fixed code. Each mutant: back up src/ to a unique dir,
# apply one sed, run the ops spec files, record KILLED/SURVIVED, restore.
# Usage: bash round2-mutants.sh <absolute output file>
set -uo pipefail
OUT=${1:?absolute output file}
API=$(cd "$(dirname "$0")/../../../../apps/services/api" && pwd)
cd "$API"
BK="${TMPDIR:-/tmp}/t41-r2m-src-$$"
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

run B1a src/ops/restore.ts 's/await ageDecrypt(ageBin, sealed, clear);/await ageDecrypt(ageBin, archivePath, clear);/' 'restore decrypts the backup-dir path again instead of the hashed private copy (QA B1)'
run B1b src/ops/restore.ts "s/const sealed = join(dataDir, /const sealed = join(opts.backupDir, /" 'private copy made in the backup dir (attacker-writable) instead of the data volume'
run R1 src/ops/backup.ts "s/if (reread !== sha256 || recorded !== sha256 || header.toString('latin1') !== AGE_HEADER) {/if (false) {/" 'post-write verification removed (retention not gated, §4)'
run R3 src/ops/sqlite-file.ts 's/    if (!ok) throw new OpsError(`integrity_check reported/    if (false) throw new OpsError(`integrity_check reported/' 'integrity_check result ignored (§1, §5 step 3)'
run R4 src/ops/restore.ts "s/const clear = join(dataDir, /const clear = join(opts.backupDir, /" 'clear database decrypted into the backup dir (§5 step 2)'
run R11 src/ops/backup.ts 's/    throw new OpsError(`cannot restrict ${dir} to mode 0700/    return; throw new OpsError(`cannot restrict ${dir} to mode 0700/' 'backup dir that cannot be restricted to 0700 accepted'
run R12a src/ops/restore.ts 's/if (!fstatSync(fd).isFile()) throw/if (false) throw/' 'non-regular archive (directory) accepted'
run R12b src/ops/restore.ts 's/constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK/constants.O_RDONLY | constants.O_NONBLOCK/' 'archive symlink followed'
run K1 src/ops/restore.ts 's/^    removeIfExists(sealed);$/    void 0;/' 'private copy of the archive left on the data volume'

diff -r "$BK" src >/dev/null && echo "src restored (diff clean)" | tee -a "$OUT" || echo "SRC NOT RESTORED" | tee -a "$OUT"
