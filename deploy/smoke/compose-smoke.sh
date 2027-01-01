#!/usr/bin/env bash
# Docker smoke test — ADR-012 §7 (t_d91d323b).
#
# Starts the compose stack with THROW-AWAY synthetic secrets (generated here,
# never printed, deleted on exit), connects to an IP address (so no SNI is
# sent, §2) and checks, through `web`:
#   1. GET /health returns 200 {"status":"ok"}, and the startup migrations
#      ran: POST /auth/prelogin returns 200 (it reads the `users` table) and
#      the database records every migration of the journal; /data is 0700 and
#      every file in it (pm.db, -journal/-wal/-shm) 0600, owner 10001, on a
#      fresh volume and again after a restart on a volume loosened to the
#      modes an older image left (0755 / 0644) — SEC-001 Vector 1;
#   2. GET /login and the deep link GET /vault return 200 with the exact CSP
#      of apps/web/csp.ts, plus nosniff / no-referrer, no Server, no HSTS;
#   3. the API port is not published (no host binding, :3000 refused) and
#      /openapi.json is not proxied; plain HTTP is not served;
#   4. started WITHOUT JWT_SECRET, `api` refuses to start and `web` never
#      becomes healthy (§6).
#
# Usage: deploy/smoke/compose-smoke.sh [IP]   (default: first host address)
# Env:   PM_SMOKE_PORT (default 8443), PM_SMOKE_PROJECT (default pm-smoke),
#        PM_SMOKE_BUILD=0 to reuse already built images.
# Uses its own compose project and --env-file: an operator's .env and data
# volumes are never read or touched. Stop a running stack first: both use the
# fixed 172.31.250.0/29 network.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT"

IP=${1:-$(hostname -I | awk '{print $1}')}
PORT=${PM_SMOKE_PORT:-8443}
PROJECT=${PM_SMOKE_PROJECT:-pm-smoke}
BASE="https://${IP}:${PORT}"
WORK=$(mktemp -d)
ENV_FILE="$WORK/smoke.env"
FAILS=0

compose() { docker compose -p "$PROJECT" --env-file "$ENV_FILE" "$@"; }

cleanup() {
	compose down -v --remove-orphans >/dev/null 2>&1 || true
	rm -f "$ENV_FILE" "$WORK"/*.txt
	rmdir "$WORK" 2>/dev/null || true
}
trap cleanup EXIT

# Pattern checks grep a here-string (`grep -q PAT <<<"$var"`), never a
# producer piped into grep -q: grep -q exits on its first match, the producer
# can then die of SIGPIPE, and under pipefail the pipeline returns 141 — a
# false FAIL on a positive check, a false PASS on a negative one (t_db0a193d).
pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; FAILS=$((FAILS + 1)); }

write_env() { # $1 = with JWT_SECRET (1) or without (0)
	umask 077
	{
		echo "PM_SITE_ADDRESS=${BASE}"
		echo "PM_HTTPS_PORT=${PORT}"
		echo "PRELOGIN_FAKE_KEY=$(openssl rand -base64 32)"
		if [ "$1" = 1 ]; then echo "JWT_SECRET=$(openssl rand -hex 32)"; fi
	} >"$ENV_FILE"
}

# Expected CSP, read from the source of truth (not from the image).
EXPECTED_CSP=$(node --experimental-strip-types --no-warnings deploy/smoke/print-csp.ts)
[ -n "$EXPECTED_CSP" ] || { echo "cannot read the CSP from apps/web/csp.ts"; exit 2; }

echo "== smoke target ${BASE} (project ${PROJECT})"
echo "== phase 1: full stack with synthetic secrets"
write_env 1
BUILD_FLAG=--build
[ "${PM_SMOKE_BUILD:-1}" = 0 ] && BUILD_FLAG=
# shellcheck disable=SC2086
if ! compose up -d $BUILD_FLAG --wait --wait-timeout 180; then
	compose ps -a
	compose logs --no-color
	echo "FAIL  stack did not become healthy"
	exit 1
fi
compose ps

# curl: connect to the IP literal → no SNI; -k because the CA is Caddy's own.
hdr() { curl -sk -o /dev/null -D - "$1" | tr -d '\r'; }
status_of() { curl -sk -o /dev/null -w '%{http_code}' "$1"; }

# 1. /health through the proxy
body=$(curl -sk "${BASE}/health")
code=$(status_of "${BASE}/health")
if [ "$code" = 200 ] && grep -q '"status":"ok"' <<<"$body"; then
	pass "GET /health → 200 ${body}"
else
	fail "GET /health → ${code} ${body}"
fi

# 1b. the startup migrations ran (ADR-012 §4, t_540074a2). /health never
# touches the database, so it stays 200 on an empty one. POST /auth/prelogin
# reads the `users` table: through the proxy it must return 200 with a salt
# (an unknown identifier gets the deterministic fake parameters). On an
# unmigrated database the lookup throws and the API answers 500.
pl=$(curl -sk -X POST -H 'content-type: application/json' \
	--data '{"identifier":"smoke@example.test"}' -w '\n%{http_code}' "${BASE}/auth/prelogin" || true)
pl_code=$(printf '%s\n' "$pl" | tail -n 1)
pl_body=$(printf '%s\n' "$pl" | sed '$d')
if [ "$pl_code" = 200 ] && grep -q '"salt":"' <<<"$pl_body"; then
	pass "POST /auth/prelogin → 200 with salt (users table present: database migrated)"
else
	fail "POST /auth/prelogin → ${pl_code} $(printf '%s' "$pl_body" | head -c 200) (database not migrated?)"
fi
# Every migration of the source journal is recorded in the container's
# database: catches an image that ships an incomplete migrations folder.
expected_migrations=$(grep -c '"tag":' apps/services/api/migrations/meta/_journal.json || true)
# shellcheck disable=SC2016
applied_migrations=$(compose exec -T api node -e '
const Database = require("better-sqlite3");
const db = new Database(process.env.DATABASE_URL, { readonly: true, fileMustExist: true });
console.log(db.prepare("SELECT count(*) AS n FROM __drizzle_migrations").get().n);
' 2>&1 || true)
if [ "$(printf '%s\n' "$applied_migrations" | tail -n 1)" = "$expected_migrations" ]; then
	pass "api database records ${expected_migrations}/${expected_migrations} migrations of the journal"
else
	fail "api database migrations, expected ${expected_migrations}: $(grep -m 1 -E 'Error|^[0-9]+$' <<<"$applied_migrations" || tail -n 1 <<<"$applied_migrations")"
fi

# 1c. SEC-001 Vector 1 (t_8ec891a1): the database is readable by the API user
# only. /data is 0700 and owned by 10001; pm.db and every other file in /data
# (-journal/-wal/-shm, copies) are 0600 and owned by 10001.
check_data_modes() { # $1 = label
	local label=$1 listing line mode owner name seen_db=0
	# One `stat` line per entry: "<octal mode> <uid>:<gid> <path>".
	# shellcheck disable=SC2016
	listing=$(compose exec -T api sh -c 'stat -c "%a %u:%g %n" /data /data/* /data/.[!.]* 2>/dev/null; true' 2>&1 || true)
	while IFS= read -r line; do
		[ -n "$line" ] || continue
		read -r mode owner name <<<"$line"
		case "$name" in
			/data)
				if [ "$mode" = 700 ] && [ "$owner" = 10001:10001 ]; then
					pass "${label}: /data mode ${mode} owner ${owner}"
				else
					fail "${label}: /data mode ${mode} owner ${owner} (expected 700 10001:10001)"
				fi
				;;
			/data/*)
				[ "$name" = /data/pm.db ] && seen_db=1
				if [ "$mode" = 600 ] && [ "$owner" = 10001:10001 ]; then
					pass "${label}: ${name} mode ${mode} owner ${owner}"
				else
					fail "${label}: ${name} mode ${mode} owner ${owner} (expected 600 10001:10001)"
				fi
				;;
			*)
				fail "${label}: unexpected stat output: ${line}"
				;;
		esac
	done <<<"$listing"
	[ "$seen_db" = 1 ] || fail "${label}: /data/pm.db not found ($(head -c 200 <<<"$listing"))"
}
check_data_modes "fresh volume"

# 1d. A volume written by an older image (pm.db 0644 in a 0755 /data) is
# tightened on the next start: loosen the modes from inside the container,
# restart `api`, check again.
compose exec -T api sh -c 'chmod 0755 /data && chmod 0644 /data/pm.db' >/dev/null 2>&1 || true
loose=$(compose exec -T api sh -c 'stat -c %a /data /data/pm.db | tr "\n" " "' 2>&1 || true)
if [ "$loose" = "755 644 " ]; then
	pass "loosened the volume like an older image left it (/data 755, pm.db 644)"
else
	fail "could not loosen the volume modes for the upgrade check (${loose})"
fi
if compose restart api >/dev/null 2>&1 && compose up -d --wait --wait-timeout 120 >/dev/null 2>&1; then
	pass "api restarted and healthy after the loosening"
else
	fail "api did not come back healthy after restart"
	compose logs --no-color api | tail -n 5
fi
check_data_modes "after restart on a loosened volume"

# 2. documents and deep link: status + exact CSP + other headers
for path in / /login /vault; do
	h=$(hdr "${BASE}${path}")
	code=$(printf '%s\n' "$h" | awk 'NR==1{print $2}')
	csp=$(printf '%s\n' "$h" | sed -n 's/^[Cc]ontent-[Ss]ecurity-[Pp]olicy: //p')
	[ "$code" = 200 ] && pass "GET ${path} → 200" || fail "GET ${path} → ${code}"
	if [ "$csp" = "$EXPECTED_CSP" ]; then pass "GET ${path} CSP exact: ${csp}"; else fail "GET ${path} CSP '${csp}'"; fi
	grep -qi '^x-content-type-options: nosniff$' <<<"$h" && pass "GET ${path} nosniff" || fail "GET ${path} nosniff missing"
	grep -qi '^referrer-policy: no-referrer$' <<<"$h" && pass "GET ${path} no-referrer" || fail "GET ${path} Referrer-Policy missing"
	grep -qi '^server:' <<<"$h" && fail "GET ${path} Server header present" || pass "GET ${path} no Server header"
	grep -qi '^via:' <<<"$h" && fail "GET ${path} Via header present" || pass "GET ${path} no Via header"
	grep -qi '^strict-transport-security:' <<<"$h" && fail "GET ${path} HSTS sent with tls internal" || pass "GET ${path} no HSTS (tls internal)"
done
h=$(hdr "${BASE}/health")
csp=$(printf '%s\n' "$h" | sed -n 's/^[Cc]ontent-[Ss]ecurity-[Pp]olicy: //p')
[ "$csp" = "$EXPECTED_CSP" ] && pass "GET /health CSP exact (proxied response)" || fail "GET /health CSP '${csp}'"
grep -qiE '^(via|server):' <<<"$h" && fail "GET /health leaks Via/Server" || pass "GET /health no Via/Server header"

# 3. API not published; /openapi.json not proxied; no plain HTTP
api_id=$(compose ps -q api)
bindings=$(docker inspect "$api_id" --format '{{json .HostConfig.PortBindings}}')
if [ "$bindings" = "{}" ] || [ "$bindings" = "null" ]; then pass "api has no published port (${bindings})"; else fail "api publishes ${bindings}"; fi
for svc in api web; do
	u=$(docker inspect "$(compose ps -q "$svc")" --format '{{.Config.User}}')
	[ "$u" = "10001:10001" ] && pass "${svc} runs as non-root ${u}" || fail "${svc} user '${u}'"
done
api3000=$(curl -s -m 3 "http://${IP}:3000/health" 2>/dev/null || true)
if grep -q '"version":' <<<"$api3000"; then
	fail "http://${IP}:3000/health answers like the API"
else
	pass "http://${IP}:3000 does not reach the API (refused, or another host service)"
fi
ctype=$(curl -sk -o /dev/null -w '%{content_type}' "${BASE}/openapi.json")
case "$ctype" in
	text/html*) pass "/openapi.json not proxied (SPA fallback, ${ctype})" ;;
	*) fail "/openapi.json served as ${ctype}" ;;
esac
plain=$(curl -s -m 3 -o /dev/null -w '%{http_code}' "http://${IP}:${PORT}/" || true)
if [ "$plain" = 200 ]; then fail "plain HTTP on :${PORT} → 200"; else pass "plain HTTP on :${PORT} not served (${plain})"; fi

compose logs --no-color api | sed -n '1,5p'
compose down -v --remove-orphans >/dev/null

# 4. no JWT_SECRET → api refuses, web never healthy
echo "== phase 2: started without JWT_SECRET"
write_env 0
if compose up -d --wait --wait-timeout 60 >"$WORK/up2.txt" 2>&1; then
	fail "stack came up without JWT_SECRET"
else
	pass "compose up fails without JWT_SECRET ($(tail -n 1 "$WORK/up2.txt"))"
fi
api_logs=$(compose logs --no-color api 2>&1 || true)
if grep -q 'startup refused: JWT_SECRET must be set in production' <<<"$api_logs"; then
	pass "api log: startup refused: JWT_SECRET must be set in production"
else
	fail "api refusal message not found"
	compose logs --no-color api | tail -n 5
fi
web_id=$(compose ps -a -q web)
web_health=$( [ -n "$web_id" ] && docker inspect "$web_id" --format '{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' || echo "not-created")
case "$web_health" in
	*healthy) case "$web_health" in *unhealthy) pass "web not healthy (${web_health})" ;; *) fail "web healthy (${web_health})" ;; esac ;;
	*) pass "web not healthy (${web_health})" ;;
esac

echo "== result: ${FAILS} failure(s)"
[ "$FAILS" = 0 ]
