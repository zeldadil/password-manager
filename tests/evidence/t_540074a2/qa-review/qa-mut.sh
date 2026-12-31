#!/usr/bin/env bash
# qa independent mutation run for t_540074a2 / PR #253.
# Usage: bash qa-mut.sh <repo> <commit> <base-commit> <out-dir> <IP>
set -uo pipefail
REPO=$1; COMMIT=$2; BASE=$3; OUT=$4; IP=$5
W="${TMPDIR:?}/qa540-$$"
mkdir -p "$OUT" "$W"

export_tree() {
	mkdir -p "$1"
	git -C "$REPO" archive "$COMMIT" | tar -x -C "$1"
	sed -i -e 's/172\.31\.250\./172.31.254./g' \
		-e 's/password-manager-api:local/pm-qa540-api:local/' \
		-e 's/password-manager-web:local/pm-qa540-web:local/' "$1/compose.yaml"
}
run_smoke() { # name tree build
	echo "=== run $1 $(date -u +%FT%TZ) commit=${COMMIT}" >"$OUT/$1.txt"
	(cd "$2" && PM_SMOKE_PORT=19443 PM_SMOKE_PROJECT="pm-qa540-$1" PM_SMOKE_BUILD="$3" \
		bash deploy/smoke/compose-smoke.sh "$IP") </dev/null >>"$OUT/$1.txt" 2>&1
	local rc=$?
	echo "=== exit $rc" >>"$OUT/$1.txt"
	echo "$1: exit $rc  PASS=$(grep -c '^PASS' "$OUT/$1.txt") FAIL=$(grep -c '^FAIL' "$OUT/$1.txt")"
}

# 1 control
export_tree "$W/control"
grep -n '^CMD' "$W/control/apps/services/api/Dockerfile"
run_smoke control "$W/control" 1

# 2 M5: CMD without migrate.ts, new smoke
export_tree "$W/m5"
sed -i 's|^CMD .*|CMD ["sh", "-c", "exec node --import tsx src/index.ts"]|' "$W/m5/apps/services/api/Dockerfile"
diff -u "$W/control/apps/services/api/Dockerfile" "$W/m5/apps/services/api/Dockerfile" >"$OUT/m5.Dockerfile.diff"
run_smoke m5 "$W/m5" 1
# 3 same M5 image, pre-fix smoke from base
git -C "$REPO" show "${BASE}:deploy/smoke/compose-smoke.sh" >"$W/m5/deploy/smoke/compose-smoke.sh" || { echo "git show failed"; exit 3; }
run_smoke m5-oldsmoke "$W/m5" 0

# 4 M-partial: image ships 5 of 6 migrations; smoke reads the full source journal
export_tree "$W/partial"
node "$(dirname "$0")/drop-last-migration.mjs" "$W/partial/apps/services/api/migrations" | tee "$OUT/partial.mutation.txt"
run_smoke partial-build "$W/partial" 1
# restore full migrations in the source tree (not in the image) and re-run without rebuild
git -C "$REPO" archive "$COMMIT" apps/services/api/migrations | tar -x -C "$W/partial"
grep -c '"tag":' "$W/partial/apps/services/api/migrations/meta/_journal.json" >>"$OUT/partial.mutation.txt"
run_smoke partial "$W/partial" 0

docker rmi pm-qa540-api:local pm-qa540-web:local >/dev/null 2>&1 || true
echo done
