#!/usr/bin/env bash
# Docker-level mutants of the ADR-015 drill (t_41f1c1ec): each mutant is a
# fresh `git archive` export of the branch, patched like the control run
# (network 172.31.251.x, own image tags, port 18443, so the operator stack on
# the host is never touched), plus ONE mutation; the drill rebuilds the
# images and must report FAIL. Usage: bash drill-mutants.sh <absolute out dir>
set -uo pipefail
OUT=${1:?absolute output dir}
REPO=$(cd "$(dirname "$0")/../../.." && pwd)
IP=$(hostname -I | awk '{print $1}')
mkdir -p "$OUT"

export_tree() { # $1 dir
	mkdir -p "$1"
	git -C "$REPO" archive HEAD | tar -x -C "$1"
	sed -i -e 's/172\.31\.250\./172.31.251./g' \
		-e 's/password-manager-api:local/pm-t41m-api:local/' \
		-e 's/password-manager-web:local/pm-t41m-web:local/' \
		-e 's/password-manager-backup:local/pm-t41m-backup:local/' "$1/compose.yaml"
	ln -s "$REPO/node_modules" "$1/node_modules"
	for p in packages/crypto apps/services/api; do ln -s "$REPO/$p/node_modules" "$1/$p/node_modules"; done
}

mutant() { # $1 id, $2 file, $3 sed, $4 description
	local dir="${TMPDIR:-/tmp}/t41-mut-$1-$$"
	export_tree "$dir"
	cp "$dir/$2" "$dir/$2.orig"
	sed -i "$3" "$dir/$2"
	if cmp -s "$dir/$2" "$dir/$2.orig"; then
		echo "$1 NOT-APPLIED  $4" | tee -a "$OUT/summary.txt"
		return
	fi
	rm -f "$dir/$2.orig"
	(cd "$dir" && PM_DRILL_PORT=18443 PM_DRILL_PROJECT=pm-t41m-drill PM_DRILL_BUILD=1 \
		bash deploy/smoke/backup-restore-drill.sh "$IP") >"$OUT/$1.txt" 2>&1
	local rc=$? fails
	fails=$(grep -c '^FAIL' "$OUT/$1.txt")
	if [ "$rc" != 0 ] && [ "$fails" -gt 0 ]; then
		echo "$1 KILLED ($fails FAIL line(s))  $4" | tee -a "$OUT/summary.txt"
		grep '^FAIL' "$OUT/$1.txt" | sed 's/^/      /' | tee -a "$OUT/summary.txt"
	else
		echo "$1 SURVIVED (rc=$rc)  $4" | tee -a "$OUT/summary.txt"
	fi
}

: >"$OUT/summary.txt"
mutant D1 apps/services/api/src/ops/restore.ts 's/const purged = purgeSessions(clear);/const purged = { sessions: 0, refreshTokens: 0 };/' 'restore keeps the sessions (§6)'
mutant D2 apps/services/api/docker-start.sh 's/src\/migrate.ts --pre-migration-snapshot/src\/migrate.ts/' 'start command takes no pre-migration snapshot (§8)'
mutant D3 deploy/backup/pm-backup.sh 's/^\tif api_running; then/\tif false; then/' 'restore allowed while api runs (§5 step 5)'
mutant D4 apps/services/api/src/migrate.ts "s/if (state === 'newer') {/if (false) {/" 'API starts on a newer schema (§7)'
mutant D5 apps/services/api/src/ops/restore.ts 's/if (actual !== opts.expectSha256) {/if (false) {/' 'restore ignores --expect-sha256 (§3)'
