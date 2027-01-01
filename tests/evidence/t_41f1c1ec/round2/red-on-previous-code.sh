#!/usr/bin/env bash
# Round 2 (QA review round 1 fixes), t_41f1c1ec: the NEW specs must FAIL on
# the previous source (commit c896ad2, the head QA reviewed) and pass on the
# fixed source. Puts c896ad2's src/ops in place, runs the ops spec files,
# restores the working tree copy, and proves src/ is back (diff clean).
# Usage: bash red-on-previous-code.sh <absolute output file>
set -uo pipefail
OUT=${1:?absolute output file}
API=$(cd "$(dirname "$0")/../../../../apps/services/api" && pwd)
REPO=$(cd "$API/../../.." && pwd)
cd "$API"
BK="${TMPDIR:-/tmp}/t41-r2-src-$$"
cp -r src "$BK"
: >"$OUT"
for f in backup.ts restore.ts sqlite-file.ts archive.ts backup-cli.ts; do
	git -C "$REPO" show "c896ad2:apps/services/api/src/ops/$f" >"src/ops/$f"
done
echo "== ops specs on c896ad2 src/ops (previous code)" | tee -a "$OUT"
npx vitest run tests/ops-archive.unit.test.ts tests/ops-pre-migration.test.ts tests/ops-backup-restore.test.ts 2>&1 |
	sed 's/\x1b\[[0-9;]*m//g' | grep -E '^\s+(×|✓) |Tests ' | grep -E '×|Tests ' | tee -a "$OUT"
cp "$BK"/ops/*.ts src/ops/
diff -r "$BK" src >/dev/null && echo "src restored (diff clean)" | tee -a "$OUT" || echo "SRC NOT RESTORED" | tee -a "$OUT"
echo "== ops specs on the fixed src/ops" | tee -a "$OUT"
npx vitest run tests/ops-archive.unit.test.ts tests/ops-pre-migration.test.ts tests/ops-backup-restore.test.ts 2>&1 |
	sed 's/\x1b\[[0-9;]*m//g' | grep -E 'Tests ' | tee -a "$OUT"
