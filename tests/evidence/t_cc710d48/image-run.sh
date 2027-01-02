#!/usr/bin/env bash
# t_cc710d48 — API production image without the native `argon2` binding.
#
# Usage: bash image-run.sh <commit> <absolute-output-dir> <IP>
#   BASE_COMMIT (default origin/master) is built too, as the control that the
#   search does find the binding when it is a production dependency.
#
# Works on `git archive` exports in $TMPDIR, never on the checkout, and never
# touches an operator stack on the host: in each export only, the fixed
# network 172.31.250.0/29 becomes 172.31.254.0/29 (TRUST_PROXY and both
# addresses follow) and the image tags become pm-tcc710-<label>-{api,web}:local.
# Port 18443. Secrets are throw-away (openssl rand) in a 0600 env file that is
# deleted on exit.
#
# Steps:
#   1. `docker compose build api` for <commit> (branch) and BASE_COMMIT (base);
#   2. search the image: /app/node_modules for an `argon2` entry and `argon2.node`
#      (branch: expect none; base: expect hits), plus the whole of /app;
#   3. deploy/smoke/compose-smoke.sh on the branch export (api healthy, etc.);
#   4. branch stack up again → api health status, then the register / login /
#      unlock client (auth-smoke-client.mts, run from the checkout) → down -v.
set -uo pipefail

COMMIT=$1
OUT=$2
IP=$3
BASE_COMMIT=${BASE_COMMIT:-origin/master}
REPO=$(git rev-parse --show-toplevel)
PORT=18443
W="${TMPDIR:-/tmp}/tcc710-$$"
mkdir -p "$OUT" "$W"
ENV_FILE="$W/stack.env"
AUTH_PROJECT=pm-tcc710-auth

cleanup() {
	(cd "$W/branch" 2>/dev/null && docker compose -p "$AUTH_PROJECT" --env-file "$ENV_FILE" down -v --remove-orphans >/dev/null 2>&1) || true
	rm -f "$ENV_FILE"
}
trap cleanup EXIT

umask 077
{
	echo "PM_SITE_ADDRESS=https://${IP}:${PORT}"
	echo "PM_HTTPS_PORT=${PORT}"
	echo "PRELOGIN_FAKE_KEY=$(openssl rand -base64 32)"
	echo "JWT_SECRET=$(openssl rand -hex 32)"
} >"$ENV_FILE"
umask 022

export_tree() { # $1 = label, $2 = commit
	mkdir -p "$W/$1"
	git -C "$REPO" archive "$2" | tar -x -C "$W/$1"
	sed -i -e 's/172\.31\.250\./172.31.254./g' \
		-e "s/password-manager-api:local/pm-tcc710-$1-api:local/" \
		-e "s/password-manager-web:local/pm-tcc710-$1-web:local/" \
		-e "s/password-manager-backup:local/pm-tcc710-$1-backup:local/" "$W/$1/compose.yaml"
}

inspect_image() { # $1 = image → prints the search, returns the hit count on stdout's last line
	docker run --rm --entrypoint sh "$1" -c '
		echo "-- find /app/node_modules \\( -name argon2 -o -name argon2.node -o -name \"argon2@*\" \\)"
		find /app/node_modules \( -name argon2 -o -name argon2.node -o -name "argon2@*" \) 2>/dev/null
		echo "-- find /app \\( -name argon2 -o -name argon2.node \\) (whole app tree, workspace links included)"
		find /app \( -name argon2 -o -name argon2.node \) 2>/dev/null
		echo "-- find /app -iname \"*argon2*.node\" (the binding ships as prebuilds/<platform>/argon2.<libc>.node)"
		find /app -iname "*argon2*.node" 2>/dev/null
		echo "-- find /app -iname \"*argon2*\", argon2-browser paths excluded (the browser KDF stays, by design)"
		find /app -iname "*argon2*" 2>/dev/null | grep -v "argon2-browser"
		echo "-- every *argon2* entry under /app/node_modules/.pnpm (info)"
		ls -1 /app/node_modules/.pnpm | grep -i argon2 || echo "(none)"
		echo "-- hits: $( { find /app/node_modules \( -name argon2 -o -name argon2.node -o -name "argon2@*" \); find /app \( -name argon2 -o -name argon2.node -o -iname "*argon2*.node" \); find /app -iname "*argon2*" | grep -v "argon2-browser"; } 2>/dev/null | sort -u | wc -l)"
	'
}

for label in branch base; do
	if [ "$label" = branch ]; then c=$COMMIT; else c=$BASE_COMMIT; fi
	export_tree "$label" "$c"
	{
		echo "=== ${label}: $(git -C "$REPO" rev-parse --short "$c") ($c) $(date -u +%FT%TZ)"
		echo "--- packages/crypto/package.json dependencies / devDependencies"
		sed -n '/"dependencies"/,/^  }$/p' "$W/$label/packages/crypto/package.json"
		echo "--- docker compose build api"
		(cd "$W/$label" && docker compose -p "pm-tcc710-$label" --env-file "$ENV_FILE" build api 2>&1 | tail -n 4)
		echo "--- build exit: $? (pipefail: the build's status)"
		img="pm-tcc710-${label}-api:local"
		echo "--- image ${img}: $(docker image inspect "$img" --format '{{.Id}} size={{.Size}}')"
		inspect_image "$img"
	} >"$OUT/image-${label}.txt" 2>&1
	hits=$(sed -n 's/^-- hits: \([0-9]*\)$/\1/p' "$OUT/image-${label}.txt")
	echo "${label}: argon2 hits in image = ${hits:-?}"
done

branch_hits=$(sed -n 's/^-- hits: \([0-9]*\)$/\1/p' "$OUT/image-branch.txt")
base_hits=$(sed -n 's/^-- hits: \([0-9]*\)$/\1/p' "$OUT/image-base.txt")
{
	if [ "$branch_hits" = 0 ]; then echo "PASS  branch image: no argon2 / argon2.node under /app"; else echo "FAIL  branch image: ${branch_hits} argon2 hit(s)"; fi
	if [ "${base_hits:-0}" -gt 0 ]; then echo "PASS  control: base image has ${base_hits} argon2 hit(s), so the search finds the binding when it is shipped"; else echo "FAIL  control: base image has no hit (search proves nothing)"; fi
} | tee "$OUT/image-verdict.txt"

# 3. compose smoke on the branch export
{
	echo "=== compose-smoke.sh, branch export, $(date -u +%FT%TZ)"
	(cd "$W/branch" && PM_SMOKE_PORT=$PORT PM_SMOKE_PROJECT=pm-tcc710-smoke PM_SMOKE_BUILD=1 bash deploy/smoke/compose-smoke.sh "$IP")
	echo "=== exit $?"
} >"$OUT/compose-smoke.txt" 2>&1
tail -n 2 "$OUT/compose-smoke.txt"

# 4. register / login / unlock
{
	echo "=== auth smoke, branch images, $(date -u +%FT%TZ)"
	cd "$W/branch"
	if docker compose -p "$AUTH_PROJECT" --env-file "$ENV_FILE" up -d --wait --wait-timeout 180 >/dev/null 2>&1; then
		docker compose -p "$AUTH_PROJECT" --env-file "$ENV_FILE" ps --format '{{.Service}} {{.Image}} {{.Status}}'
		api_id=$(docker compose -p "$AUTH_PROJECT" --env-file "$ENV_FILE" ps -q api)
		echo "api health: $(docker inspect "$api_id" --format '{{.State.Health.Status}}')"
		cd "$REPO"
		NODE_TLS_REJECT_UNAUTHORIZED=0 NODE_NO_WARNINGS=1 PM_SMOKE_BASE="https://${IP}:${PORT}" \
			pnpm --silent --filter @password-manager/api exec tsx "$REPO/tests/evidence/t_cc710d48/auth-smoke-client.mts"
		echo "=== client exit $?"
		cd "$W/branch"
		echo "--- api log (first lines)"
		docker compose -p "$AUTH_PROJECT" --env-file "$ENV_FILE" logs --no-color api 2>&1 | sed -n '1,6p'
	else
		echo "FAIL  stack did not become healthy"
		docker compose -p "$AUTH_PROJECT" --env-file "$ENV_FILE" ps -a
	fi
	docker compose -p "$AUTH_PROJECT" --env-file "$ENV_FILE" down -v --remove-orphans >/dev/null 2>&1
} >"$OUT/auth-smoke.txt" 2>&1
grep -E '^(PASS|FAIL|api health|===)' "$OUT/auth-smoke.txt"

docker rmi pm-tcc710-branch-api:local pm-tcc710-base-api:local pm-tcc710-branch-web:local >/dev/null 2>&1 || true
