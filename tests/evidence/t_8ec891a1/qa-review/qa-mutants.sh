#!/usr/bin/env bash
# QA independent mutation run for t_8ec891a1 / PR #277 — mutants NOT in the
# implementer's set. Usage: bash qa-mutants.sh <commit> <abs-out-dir> <IP> [names...]
#   control     unmodified                                   → exit 0
#   q1-loose-bak   start script writes a 0644 regular-name copy into /data
#                  (simulates an ADR-015 backup written under umask 022)  → exit 1
#   q2-loose-dot   same with a dot-file name (.pm.db.bak) — hidden-glob coverage → exit 1
#   q3-no-dirchmod start script without the `chmod 0700 $data_dir` only
#                  (image 0700 + file loop kept)             → exit 1 (restart check)
#   q4-no-filechmod start script without the file loop only (dir chmod kept) → exit 1
#   q5-umask-late  `umask 077` moved after the migrations (fresh pm.db created 0644,
#                  chmod loop ran before it existed)          → exit 1
set -uo pipefail
COMMIT=$1; OUT=$2; IP=$3; shift 3
NAMES=("$@")
[ ${#NAMES[@]} -gt 0 ] || NAMES=(control q1-loose-bak q2-loose-dot q3-no-dirchmod q4-no-filechmod q5-umask-late)
REPO=$(git rev-parse --show-toplevel)
API=apps/services/api
S=$API/docker-start.sh
W="${TMPDIR:-/tmp}/qa-t8ec-mut-$$"
mkdir -p "$OUT"

export_tree() {
	mkdir -p "$1"
	git -C "$REPO" archive "$COMMIT" | tar -x -C "$1"
	sed -i -e 's/172\.31\.250\./172.31.252./g' \
		-e 's/password-manager-api:local/qa-t8ec-api:local/' \
		-e 's/password-manager-web:local/qa-t8ec-web:local/' "$1/compose.yaml"
}

mutate() { # $1 name, $2 tree
	local t=$2/$S
	case "$1" in
	control) ;;
	q1-loose-bak) sed -i 's|^node --import tsx src/migrate.ts$|node --import tsx src/migrate.ts\n(umask 022; cat "$DATABASE_URL" > "$(dirname "$DATABASE_URL")/pm.db.bak")|' "$t" ;;
	q2-loose-dot) sed -i 's|^node --import tsx src/migrate.ts$|node --import tsx src/migrate.ts\n(umask 022; cat "$DATABASE_URL" > "$(dirname "$DATABASE_URL")/.pm.db.bak")|' "$t" ;;
	q3-no-dirchmod) sed -i 's|if ! chmod 0700 "\$data_dir"; then|if false; then|' "$t" ;;
	q4-no-filechmod) sed -i 's|if \[ -e "\$f" \] \&\& ! chmod 0600 "\$f"; then|if false; then|' "$t" ;;
	q5-umask-late) sed -i -e '/^umask 077$/d' -e 's|^node --import tsx src/migrate.ts$|node --import tsx src/migrate.ts\numask 077|' "$t" ;;
	esac
	if [ "$1" != control ] && cmp -s "$W/ref/$S" "$t"; then echo "SED DID NOT APPLY: $1"; return 1; fi
	diff -u "$W/ref/$S" "$t" >"$OUT/$1.diff"
	return 0
}

export_tree "$W/ref"
for n in "${NAMES[@]}"; do
	export_tree "$W/$n"
	mutate "$n" "$W/$n" || continue
	echo "=== run $n: $(date -u +%FT%TZ) commit $COMMIT" >"$OUT/$n.txt"
	(cd "$W/$n" && PM_SMOKE_PORT=18543 PM_SMOKE_PROJECT="qa-t8ec-$n" PM_SMOKE_BUILD=1 \
		bash deploy/smoke/compose-smoke.sh "$IP") >>"$OUT/$n.txt" 2>&1
	rc=$?
	echo "=== exit $rc" >>"$OUT/$n.txt"
	echo "$n: exit $rc ($(grep -c '^PASS' "$OUT/$n.txt") PASS / $(grep -c '^FAIL' "$OUT/$n.txt") FAIL)"
	grep '^FAIL' "$OUT/$n.txt" | head -5
done
docker rmi qa-t8ec-api:local qa-t8ec-web:local >/dev/null 2>&1 || true
echo "out: $OUT"
