#!/usr/bin/env bash
# qa t_cc710d48 review — AC2: API production image of (origin/master + PR #312)
# Usage: bash image-smoke.sh <repo> <out-dir> <IP>
# Isolation: git-archive export in $TMPDIR, network 172.31.252.0/29, image tags
# pm-qa312-*, compose projects pm-qa312-*, port 18543. Operator stack untouched.
set -uo pipefail
R=$1; OUT=$2; IP=$3
PORT=18543
W="$TMPDIR/qa312-img-$$"
mkdir -p "$OUT" "$W/tree"
ENV_FILE="$W/stack.env"
cleanup() {
	(cd "$W/tree" 2>/dev/null && docker compose -p pm-qa312-auth --env-file "$ENV_FILE" down -v --remove-orphans >/dev/null 2>&1) || true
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

C=$(git -C "$R" rev-parse HEAD)
git -C "$R" archive "$C" | tar -x -C "$W/tree"
sed -i -e 's/172\.31\.250\./172.31.252./g' \
	-e 's/password-manager-api:local/pm-qa312-api:local/' \
	-e 's/password-manager-web:local/pm-qa312-web:local/' \
	-e 's/password-manager-backup:local/pm-qa312-backup:local/' "$W/tree/compose.yaml"

probe() { # $1 image
	docker run --rm --entrypoint sh "$1" -c '
		echo "-- /app/node_modules entries named argon2 / argon2.node / argon2@*"
		find /app/node_modules \( -name argon2 -o -name argon2.node -o -name "argon2@*" \) 2>/dev/null
		echo "-- whole image FS (not /proc /sys): *argon2* excluding argon2-browser"
		find / -xdev \( -path /proc -o -path /sys \) -prune -o -iname "*argon2*" -print 2>/dev/null | grep -v argon2-browser | grep -v "^/proc" | sort
		echo "-- ELF native addons (*.node) anywhere under /app"
		find /app -name "*.node" 2>/dev/null | sort
		echo "-- require.resolve(\"argon2\") from packages/crypto and from the api package"
		cd /app/packages/crypto && node -e "try{console.log(\"crypto: RESOLVES \"+require.resolve(\"argon2\"))}catch(e){console.log(\"crypto: \"+e.code)}"
		cd /app/apps/services/api && node -e "try{console.log(\"api: RESOLVES \"+require.resolve(\"argon2\"))}catch(e){console.log(\"api: \"+e.code)}"
		echo "-- argon2-browser still present (client KDF dep, expected)"
		ls -d /app/node_modules/.pnpm/argon2-browser* 2>/dev/null || echo "(none)"
		echo "-- HITS=$( { find /app/node_modules \( -name argon2 -o -name argon2.node -o -name "argon2@*" \); find / -xdev \( -path /proc -o -path /sys \) -prune -o -iname "*argon2*" -print | grep -v argon2-browser; } 2>/dev/null | sort -u | wc -l)"
	'
}

{
	echo "=== qa image probe, tree $C (origin/master $(git -C "$R" rev-parse origin/master) + pr312 $(git -C "$R" rev-parse pr312)), $(date -u +%FT%TZ)"
	echo "--- packages/crypto/package.json in the export"
	sed -n '/"dependencies"/,/^  }$/p' "$W/tree/packages/crypto/package.json"
	echo "--- docker compose build api"
	(cd "$W/tree" && docker compose -p pm-qa312 --env-file "$ENV_FILE" build api >"$W/build.txt" 2>&1); echo "build exit=$?"
	tail -n 3 "$W/build.txt"
	grep -nE 'argon2|pnpm install' "$W/build.txt" | head -n 10
	echo "--- image: $(docker image inspect pm-qa312-api:local --format '{{.Id}} size={{.Size}} created={{.Created}}')"
	probe pm-qa312-api:local
	echo
	echo "=== CONTROL: operator image password-manager-api:local (built from a pre-PR master)"
	echo "--- image: $(docker image inspect password-manager-api:local --format '{{.Id}} size={{.Size}} created={{.Created}}')"
	probe password-manager-api:local
} >"$OUT/image-probe.txt" 2>&1
grep -E '^(build exit|-- HITS|crypto:|api:)' "$OUT/image-probe.txt"

# compose smoke (repo script) on the export
{
	echo "=== compose-smoke.sh on the export, $(date -u +%FT%TZ)"
	(cd "$W/tree" && PM_SMOKE_PORT=$PORT PM_SMOKE_PROJECT=pm-qa312-smoke PM_SMOKE_BUILD=1 bash deploy/smoke/compose-smoke.sh "$IP")
	echo "=== compose-smoke exit $?"
} >"$OUT/compose-smoke.txt" 2>&1
tail -n 3 "$OUT/compose-smoke.txt"

# register / login / unlock against a fresh stack of the same images
{
	echo "=== auth smoke, $(date -u +%FT%TZ)"
	cd "$W/tree"
	if docker compose -p pm-qa312-auth --env-file "$ENV_FILE" up -d --no-build --wait --wait-timeout 180 >"$W/up.txt" 2>&1; then
		docker compose -p pm-qa312-auth --env-file "$ENV_FILE" ps --format '{{.Service}} {{.Image}} {{.Status}}'
		api_id=$(docker compose -p pm-qa312-auth --env-file "$ENV_FILE" ps -q api)
		echo "api image id: $(docker inspect "$api_id" --format '{{.Image}}')"
		echo "api health: $(docker inspect "$api_id" --format '{{.State.Health.Status}}')"
		echo "api container: argon2 resolvable? $(docker exec -w /app/packages/crypto "$api_id" node -e 'try{require.resolve("argon2");console.log("YES")}catch(e){console.log(e.code)}')"
		cd "$R"
		NODE_TLS_REJECT_UNAUTHORIZED=0 NODE_NO_WARNINGS=1 PM_SMOKE_BASE="https://${IP}:${PORT}" \
			pnpm --silent --filter @password-manager/api exec tsx "$R/tests/evidence/t_cc710d48/auth-smoke-client.mts"
		echo "=== client exit $?"
		cd "$W/tree"
		echo "--- api log: lines mentioning argon2 / error (count)"
		docker compose -p pm-qa312-auth --env-file "$ENV_FILE" logs --no-color api >"$W/apilog.txt" 2>&1
		echo "argon2: $(grep -ci argon2 "$W/apilog.txt")  error-level: $(grep -cE '"level":(50|60)' "$W/apilog.txt")"
	else
		echo "FAIL  stack did not become healthy"; cat "$W/up.txt" | tail -n 5
		docker compose -p pm-qa312-auth --env-file "$ENV_FILE" ps -a
	fi
	docker compose -p pm-qa312-auth --env-file "$ENV_FILE" down -v --remove-orphans >/dev/null 2>&1
} >"$OUT/auth-smoke.txt" 2>&1
grep -E '^(PASS|FAIL|api health|===|api container)' "$OUT/auth-smoke.txt"
echo "--- leftover qa312 containers: $(docker ps -a --filter name=pm-qa312 -q | wc -l)"
docker rmi pm-qa312-api:local pm-qa312-web:local pm-qa312-backup:local >/dev/null 2>&1 || true
echo "dir: $OUT"
