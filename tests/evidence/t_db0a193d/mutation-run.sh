#!/usr/bin/env bash
# Mutation proof for t_db0a193d: after the here-string rewrite, every header
# check of deploy/smoke/compose-smoke.sh still FAILs when the header really is
# wrong, and the unmodified stack still passes.
#
# Usage: bash mutation-run.sh <repo-commit> <absolute-output-dir> <IP>
#
# Each run works on a `git archive` export of <repo-commit> in $TMPDIR, never
# on the checkout. Isolation from the other stacks on the host (operator's
# password-manager on 172.31.250.0/29 and pm-docs on 172.31.253.0/29): in the
# export only, the fixed network becomes 172.31.252.0/29 (TRUST_PROXY and both
# addresses follow) and the image tags become pm-tdb0a193d-{api,web}:local, so
# no other image is retagged. Port 18443.
#
# Runs (all with the NEW smoke):
#   control          unmodified tree, built                 → expected exit 0
#   control-2/3      same images, PM_SMOKE_BUILD=0          → expected exit 0
#   mut-referrer     Caddyfile without >Referrer-Policy     → expected exit 1
#   mut-nosniff      Caddyfile without >X-Content-Type-Options → expected exit 1
#   mut-server       Caddyfile without -Server (Caddy sends `Server: Caddy`;
#                    negative check)                        → expected exit 1
set -uo pipefail

COMMIT=$1
OUT=$2
IP=$3
REPO=$(git rev-parse --show-toplevel)
mkdir -p "$OUT"

export_tree() { # $1 = dir
	mkdir -p "$1"
	git -C "$REPO" archive "$COMMIT" | tar -x -C "$1"
	sed -i -e 's/172\.31\.250\./172.31.252./g' \
		-e 's/password-manager-api:local/pm-tdb0a193d-api:local/' \
		-e 's/password-manager-web:local/pm-tdb0a193d-web:local/' "$1/compose.yaml"
}

run_smoke() { # $1 = name, $2 = tree, $3 = PM_SMOKE_BUILD
	local name=$1 tree=$2 build=$3
	echo "=== run ${name}: $(date -u +%FT%TZ) commit=$(git -C "$REPO" rev-parse --short "$COMMIT")" >"$OUT/${name}.txt"
	(cd "$tree" && PM_SMOKE_PORT=18443 PM_SMOKE_PROJECT="pm-tdb0-${name}" PM_SMOKE_BUILD="$build" \
		bash deploy/smoke/compose-smoke.sh "$IP") >>"$OUT/${name}.txt" 2>&1
	local rc=$?
	echo "=== exit ${rc}" >>"$OUT/${name}.txt"
	echo "${name}: exit ${rc} | $(grep -c '^PASS' "$OUT/${name}.txt") PASS, $(grep -c '^FAIL' "$OUT/${name}.txt") FAIL"
	grep '^FAIL' "$OUT/${name}.txt" | sed 's/^/    /'
}

mutant() { # $1 = name, $2 = sed expression on deploy/web/Caddyfile
	export_tree "$W/$1"
	sed -i "$2" "$W/$1/deploy/web/Caddyfile"
	diff -u "$W/control/deploy/web/Caddyfile" "$W/$1/deploy/web/Caddyfile" >"$OUT/$1.Caddyfile.diff"
	[ -s "$OUT/$1.Caddyfile.diff" ] || { echo "$1: sed changed nothing"; return; }
	run_smoke "$1" "$W/$1" 1
}

W="${TMPDIR:-/tmp}/tdb0-mut-$$"

export_tree "$W/control"
run_smoke control "$W/control" 1
run_smoke control-2 "$W/control" 0
run_smoke control-3 "$W/control" 0

mutant mut-referrer '/>Referrer-Policy "no-referrer"/d'
mutant mut-nosniff '/>X-Content-Type-Options "nosniff"/d'
mutant mut-server '/^\t\t-Server$/d'

docker rmi pm-tdb0a193d-api:local pm-tdb0a193d-web:local >/dev/null 2>&1 || true
