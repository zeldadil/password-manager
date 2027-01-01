#!/usr/bin/env bash
# QA (t_db0a193d, round 1): full compose smoke of PR #267's fixed script on a
# `git archive` export, control + QA's own Caddyfile mutants (different from
# the implementer's three): 
#   mut-via   delete `-Via`                 -> expect the /health Via/Server check to FAIL
#   mut-hsts  add >Strict-Transport-Security -> expect 3x "HSTS sent with tls internal"
# Isolated: network 172.31.251.0/29, image tags pm-qa-db0a-{api,web}:local,
# compose project pm-qa-db0a-<run>, port 18445.
#   usage: docker-runs.sh <repo> <rev> <abs-out-dir> <IP>
set -uo pipefail
REPO=$1 REV=$2 OUT=$3 IP=$4
W="${TMPDIR}/qa-db0a-docker-$$"
mkdir -p "$OUT" "$W"
export_tree() {
	mkdir -p "$1"
	git -C "$REPO" archive "$REV" | tar -x -C "$1"
	sed -i -e 's/172\.31\.250\./172.31.251./g' \
		-e 's/password-manager-api:local/pm-qa-db0a-api:local/' \
		-e 's/password-manager-web:local/pm-qa-db0a-web:local/' "$1/compose.yaml"
}
run_smoke() { # name tree build
	echo "=== run $1 $(date -u +%FT%TZ) rev=$(git -C "$REPO" rev-parse --short "$REV")" >"$OUT/$1.txt"
	(cd "$2" && PM_SMOKE_PORT=18445 PM_SMOKE_PROJECT="pm-qa-db0a-$1" PM_SMOKE_BUILD="$3" \
		bash deploy/smoke/compose-smoke.sh "$IP") >>"$OUT/$1.txt" 2>&1
	rc=$?
	echo "=== exit $rc" >>"$OUT/$1.txt"
	echo "$1: exit $rc | $(grep -c '^PASS' "$OUT/$1.txt") PASS, $(grep -c '^FAIL' "$OUT/$1.txt") FAIL"
	grep '^FAIL' "$OUT/$1.txt" | sed 's/^/    /'
}
mutant() { # name sed-expr
	export_tree "$W/$1"
	sed -i "$2" "$W/$1/deploy/web/Caddyfile"
	diff -u "$W/control/deploy/web/Caddyfile" "$W/$1/deploy/web/Caddyfile" | sed 's#'"$W"'#W#g' >"$OUT/$1.Caddyfile.diff"
	[ -s "$OUT/$1.Caddyfile.diff" ] || { echo "$1: SED DID NOT APPLY"; return; }
	run_smoke "$1" "$W/$1" 1
}
export_tree "$W/control"
run_smoke control "$W/control" 1
mutant mut-via '/^\t\t-Via$/d'
mutant mut-hsts 's/^\t\t>Referrer-Policy "no-referrer"$/&\n\t\t>Strict-Transport-Security "max-age=31536000"/'
docker rmi pm-qa-db0a-api:local pm-qa-db0a-web:local >/dev/null 2>&1 || true
