#!/usr/bin/env bash
# Mutation proof for t_8ec891a1: the compose smoke must PASS on the fixed API
# image and FAIL when any part of the file-mode hardening is removed.
#
# Usage: bash mutation-run.sh <repo-commit> <absolute-output-dir> <IP>
#
# Each run works on a `git archive` export of <repo-commit> in $TMPDIR, never
# on the checkout. Isolation from any other stack on the host: in the export
# only, the fixed network 172.31.250.0/29 becomes 172.31.251.0/29 and the image
# tags become pm-t8ec891a1-{api,web}:local, so an operator's
# password-manager-*:local images are never retagged. Port 18443.
#
# Runs (all with the smoke of <repo-commit>, image rebuilt per run):
#   control      unmodified                                → expected exit 0
#   m1-master    Dockerfile + start of origin/master       → expected exit 1
#   m2-no-umask  start script without `umask 077`          → expected exit 1
#   m3-no-chmod  start script without the chmod block      → expected exit 1
#                (fresh volume still passes thanks to umask + image /data
#                0700; the loosened-volume restart check must catch it)
#   m4-no-dir    Dockerfile without `chmod 0700 /data` AND start script
#                without the chmod block                   → expected exit 1
#   old-smoke    master image (m1) with the smoke of origin/master
#                                                          → expected exit 0
#                (the gap reported by the security review)
set -uo pipefail

COMMIT=$1
OUT=$2
IP=$3
BASE_COMMIT=${BASE_COMMIT:-origin/master}
REPO=$(git rev-parse --show-toplevel)
mkdir -p "$OUT"

export_tree() { # $1 = dir
	mkdir -p "$1"
	git -C "$REPO" archive "$COMMIT" | tar -x -C "$1"
	sed -i -e 's/172\.31\.250\./172.31.251./g' \
		-e 's/password-manager-api:local/pm-t8ec891a1-api:local/' \
		-e 's/password-manager-web:local/pm-t8ec891a1-web:local/' "$1/compose.yaml"
}

run_smoke() { # $1 = name, $2 = tree, $3 = PM_SMOKE_BUILD
	local name=$1 tree=$2 build=$3
	echo "=== run ${name}: $(date -u +%FT%TZ)" >"$OUT/${name}.txt"
	(cd "$tree" && PM_SMOKE_PORT=18443 PM_SMOKE_PROJECT="pm-t8ec-${name}" PM_SMOKE_BUILD="$build" \
		bash deploy/smoke/compose-smoke.sh "$IP") >>"$OUT/${name}.txt" 2>&1
	local rc=$?
	echo "=== exit ${rc}" >>"$OUT/${name}.txt"
	echo "${name}: exit ${rc} ($(grep -c '^PASS' "$OUT/${name}.txt") PASS / $(grep -c '^FAIL' "$OUT/${name}.txt") FAIL)"
}

W="${TMPDIR:-/tmp}/t8ec-mut-$$"
API=apps/services/api

export_tree "$W/control"
run_smoke control "$W/control" 1

# m1: the API image of origin/master (no chmod, no umask), new smoke
export_tree "$W/m1-master"
git -C "$REPO" show "${BASE_COMMIT}:${API}/Dockerfile" >"$W/m1-master/${API}/Dockerfile"
diff -u "$W/control/${API}/Dockerfile" "$W/m1-master/${API}/Dockerfile" >"$OUT/m1-master.diff"
run_smoke m1-master "$W/m1-master" 1

# m2: no umask
export_tree "$W/m2-no-umask"
sed -i '/^umask 077$/d' "$W/m2-no-umask/${API}/docker-start.sh"
diff -u "$W/control/${API}/docker-start.sh" "$W/m2-no-umask/${API}/docker-start.sh" >"$OUT/m2-no-umask.diff"
run_smoke m2-no-umask "$W/m2-no-umask" 1

# m3: no chmod block at start (case ... esac removed)
export_tree "$W/m3-no-chmod"
sed -i '/^case "\${DATABASE_URL:-}" in$/,/^esac$/d' "$W/m3-no-chmod/${API}/docker-start.sh"
diff -u "$W/control/${API}/docker-start.sh" "$W/m3-no-chmod/${API}/docker-start.sh" >"$OUT/m3-no-chmod.diff"
run_smoke m3-no-chmod "$W/m3-no-chmod" 1

# m4: no chmod of /data in the image and none at start
export_tree "$W/m4-no-dir"
sed -i '/^case "\${DATABASE_URL:-}" in$/,/^esac$/d' "$W/m4-no-dir/${API}/docker-start.sh"
sed -i -e 's|^ && chown 10001:10001 /data \\$| \&\& chown 10001:10001 /data|' -e '/^ && chmod 0700 \/data$/d' "$W/m4-no-dir/${API}/Dockerfile"
{
	diff -u "$W/control/${API}/Dockerfile" "$W/m4-no-dir/${API}/Dockerfile"
	diff -u "$W/control/${API}/docker-start.sh" "$W/m4-no-dir/${API}/docker-start.sh"
} >"$OUT/m4-no-dir.diff"
run_smoke m4-no-dir "$W/m4-no-dir" 1

# old-smoke: master image + master smoke (the reviewed gap stays green)
export_tree "$W/old-smoke"
git -C "$REPO" show "${BASE_COMMIT}:${API}/Dockerfile" >"$W/old-smoke/${API}/Dockerfile"
git -C "$REPO" show "${BASE_COMMIT}:deploy/smoke/compose-smoke.sh" >"$W/old-smoke/deploy/smoke/compose-smoke.sh"
run_smoke old-smoke "$W/old-smoke" 1

docker rmi pm-t8ec891a1-api:local pm-t8ec891a1-web:local >/dev/null 2>&1 || true
