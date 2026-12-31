#!/usr/bin/env bash
# Mutation proof for t_540074a2: the compose smoke must FAIL when the API image
# starts without its migrations (src/migrate.ts dropped from the Dockerfile CMD)
# and PASS on the unmodified stack.
#
# Usage: bash mutation-run.sh <repo-commit> <absolute-output-dir> <IP>
#
# Each run works on a `git archive` export of <repo-commit> in $TMPDIR, never
# on the checkout. Isolation from any other stack on the host (an operator's
# deployment also uses compose.yaml): in the export only, the fixed network
# 172.31.250.0/29 becomes 172.31.251.0/29 (TRUST_PROXY and both addresses
# follow) and the image tags become pm-t540074a2-{api,web}:local, so the
# operator's password-manager-*:local images are never retagged. Port 18443.
#
# Runs:
#   control     unmodified Dockerfile, new smoke          → expected exit 0
#   mutant      CMD without migrate.ts, new smoke         → expected exit 1
#   mutant-old  same mutant image, smoke from <base>      → expected exit 0
#               (the surviving mutant reported by qa, for contrast)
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
		-e 's/password-manager-api:local/pm-t540074a2-api:local/' \
		-e 's/password-manager-web:local/pm-t540074a2-web:local/' "$1/compose.yaml"
}

run_smoke() { # $1 = name, $2 = tree, $3 = PM_SMOKE_BUILD
	local name=$1 tree=$2 build=$3
	echo "=== run ${name}: $(date -u +%FT%TZ) tree=${tree}" >"$OUT/${name}.txt"
	(cd "$tree" && PM_SMOKE_PORT=18443 PM_SMOKE_PROJECT="pm-t540-${name}" PM_SMOKE_BUILD="$build" \
		bash deploy/smoke/compose-smoke.sh "$IP") >>"$OUT/${name}.txt" 2>&1
	local rc=$?
	echo "=== exit ${rc}" >>"$OUT/${name}.txt"
	echo "${name}: exit ${rc}"
}

W="${TMPDIR:-/tmp}/t540-mut-$$"

# control
export_tree "$W/control"
grep -n '^CMD' "$W/control/apps/services/api/Dockerfile"
run_smoke control "$W/control" 1

# mutant: drop the migrations from the CMD
export_tree "$W/mutant"
sed -i 's|^CMD .*|CMD ["sh", "-c", "exec node --import tsx src/index.ts"]|' "$W/mutant/apps/services/api/Dockerfile"
grep -n '^CMD' "$W/mutant/apps/services/api/Dockerfile"
diff -u "$W/control/apps/services/api/Dockerfile" "$W/mutant/apps/services/api/Dockerfile" >"$OUT/mutant.Dockerfile.diff"
run_smoke mutant "$W/mutant" 1

# mutant-old: the pre-fix smoke against the same mutant image (no rebuild)
cp "$W/mutant/deploy/smoke/compose-smoke.sh" "$W/mutant/deploy/smoke/compose-smoke.new.sh"
git -C "$REPO" show "${BASE_COMMIT}:deploy/smoke/compose-smoke.sh" >"$W/mutant/deploy/smoke/compose-smoke.sh"
run_smoke mutant-old "$W/mutant" 0

docker rmi pm-t540074a2-api:local pm-t540074a2-web:local >/dev/null 2>&1 || true
