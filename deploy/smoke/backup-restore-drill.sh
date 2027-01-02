#!/usr/bin/env bash
# ADR-015 §10 restore drill — tested, not assumed (t_41f1c1ec).
#
# Full cycle on a throw-away compose project with THROW-AWAY synthetic secrets
# and a throw-away age key pair (generated here, never printed, deleted on
# exit):
#   1. start the stack; a first start without pm.db takes no §8 snapshot;
#      a synthetic account registers, unlocks, stores an entry; its refresh
#      token is checked valid and kept;
#   2. backup (deploy/backup/pm-backup.sh): archive + .sha256 mode 0600 in a
#      0700 directory, owner 10001; the printed SHA-256 is recorded; the
#      archive holds no clear data, decrypts to the SQLite database and holds
#      no .env value; retention prunes an older same-day archive only after a
#      new one is verified, and a failed backup prunes nothing;
#   3. refusals: restore while `api` runs, while it is paused, and when
#      `docker compose ps` fails (fail closed); after `down -v`: a wrong
#      --expect-sha256, a modified archive (with the recorded SHA-256, and with
#      its own SHA-256: age refuses), a wrong private key — none of them
#      creates a database;
#   4. restore into the fresh volume; the stack starts, the account unlocks
#      and decrypts its entry, the refresh token kept at step 1 gets 401 (§6);
#   5. §7: a database newer than the build is refused at API start and at
#      restore;
#   6. §8: with a pending migration the start leaves exactly one
#      pm.db.pre-migration-* (0600); a backup taken before the migration is
#      restored after it (entries made after the backup are gone, as
#      documented); a backup run with the recorded first-start date moved back
#      8 days deletes the snapshot, and so does an API start;
#   7. every file in /data is 0600 / 10001, and no secret (JWT_SECRET,
#      PRELOGIN_FAKE_KEY, age private keys, master password, refresh token,
#      entry secrets) appears in any output or container log.
#
# Usage: deploy/smoke/backup-restore-drill.sh [IP]   (default: first host address)
# Env:   PM_DRILL_PORT (default 8443), PM_DRILL_PROJECT (default pm-backup-drill),
#        PM_DRILL_BUILD=0 to reuse already built images (api, web, backup).
# Needs: docker compose, node + the workspace dependencies (pnpm install), for
# the test client deploy/smoke/backup-drill-client.mts.
# Same network as the operator stack (172.31.250.0/29): stop that one first.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT"

IP=${1:-$(hostname -I | awk '{print $1}')}
PORT=${PM_DRILL_PORT:-8443}
PROJECT=${PM_DRILL_PROJECT:-pm-backup-drill}
BASE="https://${IP}:${PORT}"
WORK=$(mktemp -d)
ENV_FILE="$WORK/drill.env"
STATE="$WORK/state.json"
BDIR="$WORK/backups"
LOG="$WORK/drill-output.txt"
FAILS=0
BACKUP_IMAGE=

compose() { docker compose -p "$PROJECT" --env-file "$ENV_FILE" "$@"; }
# The operator command under test, pointed at this project and env file.
pmb() { COMPOSE_PROJECT_NAME="$PROJECT" COMPOSE_ENV_FILES="$ENV_FILE" bash deploy/backup/pm-backup.sh "$@"; }
# Run as uid 10001 in the backup image, with the data volume (like the service).
in_backup() { compose --profile backup run --rm -T --no-deps "$@"; }
# Root helper on the backup directory (chown / inspect / tamper / clean up).
as_root_on_bdir() { docker run --rm -i --user 0 --network none -v "$BDIR:/b" --entrypoint sh "$BACKUP_IMAGE" "$@"; }

cleanup() {
	set +e
	compose --profile backup down -v --remove-orphans >/dev/null 2>&1
	if [ -n "$BACKUP_IMAGE" ] && [ -d "$BDIR" ]; then
		as_root_on_bdir -c 'find /b -mindepth 1 -delete' >/dev/null 2>&1
	fi
	rmdir "$BDIR" 2>/dev/null
	rm -f "$ENV_FILE" "$STATE" "$WORK"/*.txt "$WORK"/*.age "$WORK"/*.db "$WORK"/patterns
	rmdir "$WORK" 2>/dev/null
}
trap cleanup EXIT

# Everything printed goes to the terminal AND to $LOG (scanned for secrets at the end).
exec > >(tee -a "$LOG") 2>&1

pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; FAILS=$((FAILS + 1)); }
# Pattern checks use here-strings, never `producer | grep -q` (SIGPIPE under pipefail, t_db0a193d).
has() { grep -q -- "$1" <<<"$2"; }

client() { NODE_TLS_REJECT_UNAUTHORIZED=0 PM_DRILL_BASE="$BASE" NODE_NO_WARNINGS=1 \
	pnpm --silent --filter @password-manager/api exec tsx "$ROOT/deploy/smoke/backup-drill-client.mts" "$@"; }

# "<mode> <uid>:<gid> <name>" for every entry of /data (hidden ones included).
data_listing() {
	# shellcheck disable=SC2016
	in_backup --entrypoint sh backup -c 'cd /data && for f in * .[!.]*; do [ -e "$f" ] && stat -c "%a %u:%g %n" "$f"; done; true' 2>/dev/null
}
# Every /data entry is 0600 / 10001 (SEC-001 Vector 1, same rule as smoke check 1c).
check_data_modes() { # $1 = label
	local listing line mode owner name bad=0
	listing=$(data_listing)
	while IFS= read -r line; do
		[ -n "$line" ] || continue
		read -r mode owner name <<<"$line"
		if [ "$mode" != 600 ] || [ "$owner" != 10001:10001 ]; then
			fail "$1: /data/${name} mode ${mode} owner ${owner} (expected 600 10001:10001)"
			bad=1
		fi
	done <<<"$listing"
	[ "$bad" = 0 ] && pass "$1: every /data file is 600 10001:10001 ($(tr '\n' ' ' <<<"$listing" | sed 's/ $//'))"
	return 0
}
# /data file names matching a pattern (one per line).
data_names() { data_listing | awk '{print $3}' | grep -E -- "$1" || true; }

sql() { # $1 = JS body run with `db` = better-sqlite3 on /data/pm.db (uid 10001)
	in_backup --entrypoint node backup -e "const db = new (require('better-sqlite3'))('/data/pm.db', { fileMustExist: true }); ${1}; db.close();"
}

wait_healthy() {
	local o
	if o=$(compose up -d --wait --wait-timeout 120 2>&1); then return 0; fi
	tail -n 5 <<<"$o"
	compose ps -a
	return 1
}

journal_tags() { grep -o '"when": *[0-9]*' apps/services/api/migrations/meta/_journal.json | grep -o '[0-9]*$'; }
BUILD_TAG=$(journal_tags | sort -n | tail -n 1)
PREV_TAG=$(journal_tags | sort -n | tail -n 2 | head -n 1)
JOURNAL_LEN=$(journal_tags | wc -l | tr -d ' ')

# Backup output → archive name and SHA-256.
archive_of() { sed -n 's/^\[backup\] archive: \([^ ]*\).*/\1/p' <<<"$1" | tail -n 1; }
sha_of() { sed -n 's/^\[backup\] SHA-256: \([0-9a-f]\{64\}\)$/\1/p' <<<"$1" | tail -n 1; }
bdir_names() { as_root_on_bdir -c 'ls -1A /b' 2>/dev/null || true; }

echo "== backup/restore drill, target ${BASE} (project ${PROJECT})"

# --- setup -------------------------------------------------------------------
umask 077
: >"$ENV_FILE"
if [ "${PM_DRILL_BUILD:-1}" != 0 ]; then
	PM_SITE_ADDRESS="$BASE" compose --profile backup build >/dev/null
fi
BACKUP_IMAGE=$(PM_SITE_ADDRESS="$BASE" compose --profile backup config --images | grep -- '-backup' | head -n 1)
[ -n "$BACKUP_IMAGE" ] || { echo "cannot resolve the backup image"; exit 2; }
echo "backup image: ${BACKUP_IMAGE} ($(docker run --rm --entrypoint age "$BACKUP_IMAGE" --version))"

# Throw-away age key pairs: id1 (the operator's), id2 (a wrong one). Never printed.
docker run --rm --network none --entrypoint age-keygen "$BACKUP_IMAGE" >"$WORK/id1.txt" 2>/dev/null
docker run --rm --network none --entrypoint age-keygen "$BACKUP_IMAGE" >"$WORK/id2.txt" 2>/dev/null
PUB1=$(docker run --rm -i --network none --entrypoint age-keygen "$BACKUP_IMAGE" -y <"$WORK/id1.txt")
grep -q '^AGE-SECRET-KEY-1' "$WORK/id1.txt" && grep -q '^age1' <<<"$PUB1" || { echo "age key generation failed"; exit 2; }

mkdir -m 0700 "$BDIR"
as_root_on_bdir -c 'chown 10001:10001 /b && chmod 0700 /b'
{
	echo "PM_SITE_ADDRESS=${BASE}"
	echo "PM_HTTPS_PORT=${PORT}"
	echo "PRELOGIN_FAKE_KEY=$(openssl rand -base64 32)"
	echo "JWT_SECRET=$(openssl rand -hex 32)"
	echo "PM_BACKUP_DIR=${BDIR}"
	echo "PM_BACKUP_RECIPIENT=${PUB1}"
} >"$ENV_FILE"

# --- 1. stack + account --------------------------------------------------------
echo "== 1. stack, synthetic account, entry"
if ! compose up -d --wait --wait-timeout 180 >/dev/null 2>&1; then
	compose ps -a
	compose logs --no-color | tail -n 40
	echo "FAIL  stack did not become healthy"
	exit 1
fi
pass "stack healthy"
snaps=$(data_names '^pm\.db\.pre-migration-')
[ -z "$snaps" ] && pass "§8 first start without pm.db: no pre-migration snapshot" || fail "§8 first start left a snapshot: ${snaps}"
client seed "$STATE" || fail "seed"
client refresh "$STATE" || fail "refresh token check before the backup"

# --- 2. backup -------------------------------------------------------------------
echo "== 2. backup"
out=$(pmb restore --archive x.db.age --identity "$WORK/id1.txt" --expect-sha256 "$(printf '0%.0s' {1..64})" 2>&1) && rc=0 || rc=$?
echo "$out"
if [ "$rc" = 1 ] && has 'api container is running' "$out"; then pass "§5 step 5: restore refused while api runs"; else fail "restore while api runs: rc=${rc}"; fi
# A paused api is not stopped: unpaused, it would keep serving the moved-aside inode.
compose pause api >/dev/null 2>&1
out=$(pmb restore --archive x.db.age --identity "$WORK/id1.txt" --expect-sha256 "$(printf '0%.0s' {1..64})" 2>&1) && rc=0 || rc=$?
compose unpause api >/dev/null 2>&1
echo "$out"
if [ "$rc" = 1 ] && has 'api container is paused' "$out"; then pass "§5 step 5: restore refused while api is paused"; else fail "restore while api is paused: rc=${rc}"; fi
# Fail closed: if `docker compose ps` itself fails (a `docker` shim first on PATH
# plays an unreachable daemon), the restore is refused, not waved through.
mkdir -p "$WORK/nodocker"
printf '#!/bin/sh\necho "Cannot connect to the Docker daemon (drill shim)" >&2\nexit 1\n' >"$WORK/nodocker/docker"
chmod 700 "$WORK/nodocker/docker"
out=$(PATH="$WORK/nodocker:$PATH" pmb restore --archive x.db.age --identity "$WORK/id1.txt" --expect-sha256 "$(printf '0%.0s' {1..64})" 2>&1) && rc=0 || rc=$?
rm -f "$WORK/nodocker/docker"
rmdir "$WORK/nodocker"
echo "$out"
if [ "$rc" = 1 ] && has 'cannot check whether the api container runs' "$out"; then pass "§5 step 5: restore refused when docker compose ps fails"; else fail "restore with a failing compose ps: rc=${rc}"; fi

out=$(pmb backup 2>&1) && rc=0 || rc=$?
echo "$out"
A1=$(archive_of "$out")
S1=$(sha_of "$out")
if [ "$rc" = 0 ] && [ -n "$A1" ] && [ -n "$S1" ]; then pass "backup #1 → ${A1}, SHA-256 printed"; else fail "backup #1 rc=${rc}"; fi
has "^pm-backup-[0-9]\{8\}T[0-9]\{6\}Z-${BUILD_TAG}\.db\.age$" "$A1" && pass "archive name carries the schema tag ${BUILD_TAG}" || fail "archive name ${A1}"
# shellcheck disable=SC2016
listing=$(as_root_on_bdir -c 'stat -c "%a %u:%g %n" /b /b/*')
echo "$listing"
has "^700 10001:10001 /b$" "$listing" && pass "PM_BACKUP_DIR mode 700 owner 10001" || fail "PM_BACKUP_DIR mode"
has "^600 10001:10001 /b/${A1}$" "$listing" && pass "archive mode 600 owner 10001" || fail "archive mode"
has "^600 10001:10001 /b/${A1}.sha256$" "$listing" && pass ".sha256 mode 600 owner 10001" || fail ".sha256 mode"
recorded=$(as_root_on_bdir -c "cat '/b/${A1}.sha256'")
[ "$recorded" = "${S1}  ${A1}" ] && pass ".sha256 next to the archive = printed SHA-256" || fail ".sha256 content '${recorded}'"
leftover=$(data_names '^\.pm-')
[ -z "$leftover" ] && pass "no clear snapshot left on the data volume" || fail "leftover on /data: ${leftover}"

# Archive content (§2, §1): age format, no clear data; decrypts to the DB; no .env value.
as_root_on_bdir -c "cat '/b/${A1}'" >"$WORK/raw.age"
email=$(jq -r .email "$STATE")
[ "$(head -c 21 "$WORK/raw.age")" = "age-encryption.org/v1" ] && pass "archive is an age v1 file" || fail "archive header"
grep -q -a -F -- "SQLite format 3" "$WORK/raw.age" && fail "archive holds a clear SQLite header" || pass "archive holds no clear SQLite header"
grep -q -a -F -- "$email" "$WORK/raw.age" && fail "archive holds the account e-mail in clear" || pass "archive holds no clear account e-mail"
as_root_on_bdir -c "age -d -i - '/b/${A1}' | gunzip" <"$WORK/id1.txt" >"$WORK/plain.db"
[ "$(head -c 15 "$WORK/plain.db")" = "SQLite format 3" ] && pass "decrypted with the private key: a SQLite database" || fail "decrypted content is not SQLite"
grep -q -a -F -- "$email" "$WORK/plain.db" && pass "decrypted database holds the account" || fail "decrypted database misses the account"
sed -n 's/^\(JWT_SECRET\|PRELOGIN_FAKE_KEY\)=//p' "$ENV_FILE" >"$WORK/patterns"
grep -q -a -F -f "$WORK/patterns" "$WORK/plain.db" && fail ".env values found in the archive" || pass ".env is not in the archive (no JWT_SECRET / PRELOGIN_FAKE_KEY value)"
rm -f "$WORK/plain.db" "$WORK/raw.age"

# Keep a copy outside the naming scheme (retention never touches it), then retention.
as_root_on_bdir -c "cp -p '/b/${A1}' /b/keep-b1.db.age"
sleep 1
out=$(PM_BACKUP_RECIPIENT=age1notakey pmb backup 2>&1) && rc=0 || rc=$?
echo "$out"
names=$(bdir_names)
if [ "$rc" = 1 ] && has "^${A1}$" "$names"; then pass "failed backup (bad recipient) exits 1 and prunes nothing"; else fail "failed backup rc=${rc}"; fi
out=$(pmb backup 2>&1) && rc=0 || rc=$?
echo "$out"
A2=$(archive_of "$out")
names=$(bdir_names)
if [ "$rc" = 0 ] && has "^${A2}$" "$names" && ! has "^${A1}$" "$names" && ! has "^${A1}.sha256$" "$names" && has "^keep-b1.db.age$" "$names"; then
	pass "retention: backup #2 kept, older same-day #1 and its .sha256 pruned after #2 was verified, other files untouched"
else
	fail "retention: $(tr '\n' ' ' <<<"$names")"
fi

# --- 3. loss + refusals ---------------------------------------------------------
echo "== 3. simulated loss (down -v) and refusals"
compose down -v >/dev/null 2>&1
[ -z "$(docker volume ls -q --filter "name=^${PROJECT}_pm_data$")" ] && pass "pm_data volume deleted" || fail "pm_data still exists"

bad_sha="${S1:0:63}$([ "${S1:63:1}" = 0 ] && echo 1 || echo 0)"
out=$(pmb restore --archive keep-b1.db.age --identity "$WORK/id1.txt" --expect-sha256 "$bad_sha" 2>&1) && rc=0 || rc=$?
echo "$out"
[ "$rc" = 1 ] && has 'SHA-256 mismatch' "$out" && pass "wrong --expect-sha256 refused" || fail "wrong --expect-sha256 rc=${rc}"

# Modified archive: one byte flipped in the middle of the encrypted payload.
docker run --rm --user 0 --network none -v "$BDIR:/b" --entrypoint node "$BACKUP_IMAGE" -e "
const fs = require('fs');
fs.copyFileSync('/b/keep-b1.db.age', '/b/tampered.db.age');
fs.chownSync('/b/tampered.db.age', 10001, 10001);
const buf = fs.readFileSync('/b/tampered.db.age');
const o = Math.floor(buf.length / 2);
buf[o] ^= 0x01;
fs.writeFileSync('/b/tampered.db.age', buf);"
out=$(pmb restore --archive tampered.db.age --identity "$WORK/id1.txt" --expect-sha256 "$S1" 2>&1) && rc=0 || rc=$?
echo "$out"
[ "$rc" = 1 ] && has 'SHA-256 mismatch' "$out" && pass "modified archive refused by the recorded SHA-256" || fail "modified archive rc=${rc}"
tsha=$(as_root_on_bdir -c 'sha256sum /b/tampered.db.age' | awk '{print $1}')
out=$(pmb restore --archive tampered.db.age --identity "$WORK/id1.txt" --expect-sha256 "$tsha" 2>&1) && rc=0 || rc=$?
echo "$out"
[ "$rc" = 1 ] && has 'age could not decrypt' "$out" && pass "modified archive with its own SHA-256: age refuses it" || fail "modified archive (own sha) rc=${rc}"

out=$(pmb restore --archive keep-b1.db.age --identity "$WORK/id2.txt" --expect-sha256 "$S1" 2>&1) && rc=0 || rc=$?
echo "$out"
[ "$rc" = 1 ] && has 'age could not decrypt' "$out" && pass "wrong private key refused" || fail "wrong private key rc=${rc}"

left=$(data_names '.')
[ -z "$left" ] && pass "refused restores created nothing in the fresh volume" || fail "fresh volume after refusals: $(tr '\n' ' ' <<<"$left")"

# --- 4. restore + verify ------------------------------------------------------------
echo "== 4. restore into the fresh volume"
out=$(pmb restore --archive keep-b1.db.age --identity "$WORK/id1.txt" --expect-sha256 "$S1" 2>&1) && rc=0 || rc=$?
echo "$out"
[ "$rc" = 0 ] && has '7/7 restored database in place' "$out" && pass "restore succeeded" || fail "restore rc=${rc}"
has 'MASTER PASSWORD CHANGES' "$out" && pass "restore output warns about lost changes and password changes" || fail "restore notice missing"
wait_healthy && pass "stack healthy on the restored volume" || { fail "stack not healthy after restore"; compose logs --no-color api | tail -n 20; }
client verify "$STATE" --present before --refresh-refused || fail "verify after restore"
check_data_modes "after restore"

# --- 5. §7 newer schema --------------------------------------------------------------
echo "== 5. database newer than the build (§7)"
compose stop api >/dev/null 2>&1
sql "db.prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)').run('drill-newer-schema', ${BUILD_TAG} + 1000)"
compose up -d --no-deps api >/dev/null 2>&1 || true
seen=0
for _ in $(seq 1 30); do
	logs=$(compose logs --no-color api 2>&1 || true)
	if has 'database schema is newer than this build' "$logs"; then seen=1; break; fi
	sleep 2
done
[ "$seen" = 1 ] && pass "API start refused: database schema is newer than this build" || fail "API start on a newer schema not refused"
health=$(docker inspect "$(compose ps -a -q api)" --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' 2>/dev/null || true)
[ "$health" != healthy ] && pass "api never healthy on the newer schema (${health:-none})" || fail "api healthy on a newer schema"
compose stop api >/dev/null 2>&1
out=$(pmb backup 2>&1) && rc=0 || rc=$?
echo "$out"
AN=$(archive_of "$out")
SN=$(sha_of "$out")
out=$(pmb restore --archive "$AN" --identity "$WORK/id1.txt" --expect-sha256 "$SN" 2>&1) && rc=0 || rc=$?
echo "$out"
[ "$rc" = 1 ] && has 'database schema is newer than this build' "$out" && pass "restore refused: backup schema newer than the build" || fail "restore of a newer schema rc=${rc}"
sql "db.prepare('DELETE FROM __drizzle_migrations WHERE hash = ?').run('drill-newer-schema')"

# --- 6. §8 pre-migration snapshot, migration then restore --------------------------
echo "== 6. pending migration: snapshot, then restore of the backup taken before it (§8)"
# Bring the database back to the previous schema: undo the last migration
# (0006 only adds refresh_tokens.session_id and its index, t_b2f8021e) and drop
# its journal row. The data stays.
simulate_previous_version() {
	sql "db.exec('DROP INDEX IF EXISTS idx_refresh_tokens_session_id'); db.exec('ALTER TABLE refresh_tokens DROP COLUMN session_id'); db.prepare('DELETE FROM __drizzle_migrations WHERE created_at = ?').run(${BUILD_TAG})"
}
simulate_previous_version
out=$(pmb backup 2>&1) && rc=0 || rc=$?
echo "$out"
AO=$(archive_of "$out")
SO=$(sha_of "$out")
has "-${PREV_TAG}\.db\.age$" "$AO" && pass "backup before the migration carries the previous schema tag ${PREV_TAG}" || fail "pre-migration backup name ${AO}"
as_root_on_bdir -c "cp -p '/b/${AO}' /b/keep-old.db.age"
wait_healthy && pass "api started with a pending migration" || fail "api did not start with a pending migration"
snaps=$(data_names '^pm\.db\.pre-migration-[0-9]+$')
[ "$snaps" = "pm.db.pre-migration-${PREV_TAG}" ] && pass "exactly one snapshot: ${snaps}" || fail "snapshots after migration: $(tr '\n' ' ' <<<"$snaps")"
[ -n "$(data_names "^pm\.db\.pre-migration-${PREV_TAG}\.first-start$")" ] && pass "first-start date recorded next to it" || fail "no first-start record"
count=$(sql "console.log(db.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get().n)" 2>/dev/null | tail -n 1)
[ "$count" = "$JOURNAL_LEN" ] && pass "migration applied (${count}/${JOURNAL_LEN})" || fail "migrations applied: ${count}/${JOURNAL_LEN}"
check_data_modes "after the pending migration"
client add "$STATE" after || fail "add entry after the migration"

compose stop api >/dev/null 2>&1
out=$(pmb restore --archive keep-old.db.age --identity "$WORK/id1.txt" --expect-sha256 "$SO" 2>&1) && rc=0 || rc=$?
echo "$out"
[ "$rc" = 0 ] && pass "restored the backup taken before the migration" || fail "restore of the pre-migration backup rc=${rc}"
wait_healthy && pass "api restarted (migrated the restored database again)" || fail "api not healthy after restoring the older backup"
client verify "$STATE" --present before --absent after || fail "verify after restoring the pre-migration backup"
snaps=$(data_names '^pm\.db\.pre-migration-[0-9]+$')
[ "$snaps" = "pm.db.pre-migration-${PREV_TAG}" ] && pass "still exactly one snapshot (replaced): ${snaps}" || fail "snapshots: $(tr '\n' ' ' <<<"$snaps")"

# Expiry by the backup job: first-start date moved back 8 days.
move_record_back() {
	in_backup --entrypoint sh backup -c "date -u -d '8 days ago' +%Y-%m-%dT%H:%M:%SZ > /data/pm.db.pre-migration-${PREV_TAG}.first-start"
}
move_record_back
out=$(pmb backup 2>&1) && rc=0 || rc=$?
echo "$out"
left=$(data_names '^pm\.db\.pre-migration-')
[ "$rc" = 0 ] && [ -z "$left" ] && has 'expired' "$out" && pass "backup run deleted the snapshot 8 days after the first start" || fail "backup expiry: rc=${rc} left=$(tr '\n' ' ' <<<"$left")"

# Expiry by an API start.
compose stop api >/dev/null 2>&1
simulate_previous_version
wait_healthy || fail "api did not start (second pending migration)"
[ -n "$(data_names "^pm\.db\.pre-migration-${PREV_TAG}$")" ] && pass "second pending migration: snapshot taken" || fail "no snapshot for the second migration"
move_record_back
compose restart api >/dev/null 2>&1
# Poll the restarted container's own health status (not `compose up --wait`,
# which once failed right after `restart` in a local run, output not kept).
api_back=0
for _ in $(seq 1 60); do
	st=$(docker inspect "$(compose ps -q api)" --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' 2>/dev/null || true)
	if [ "$st" = healthy ]; then api_back=1; break; fi
	sleep 2
done
[ "$api_back" = 1 ] || { fail "api did not come back healthy after restart (${st:-no status})"; compose logs --no-color api | tail -n 10; }
left=$(data_names '^pm\.db\.pre-migration-')
[ -z "$left" ] && pass "API start deleted the snapshot 8 days after the first start" || fail "start expiry: left=$(tr '\n' ' ' <<<"$left")"
check_data_modes "end of drill"

# --- 7. no secret in any output or log ---------------------------------------------
echo "== 7. secrets in outputs and logs"
compose logs --no-color >"$WORK/compose-logs.txt" 2>&1 || true
{
	sed -n 's/^\(JWT_SECRET\|PRELOGIN_FAKE_KEY\)=//p' "$ENV_FILE"
	echo "AGE-SECRET-KEY-"
	grep -h '^AGE-SECRET-KEY-' "$WORK/id1.txt" "$WORK/id2.txt"
	jq -r '.masterPassword, .refreshToken, (.entries[] | .secret)' "$STATE"
} >"$WORK/patterns"
n=$(wc -l <"$WORK/patterns" | tr -d ' ')
hits=$(cat "$LOG" "$WORK/compose-logs.txt" | grep -c -a -F -f "$WORK/patterns" || true)
[ "$hits" = 0 ] && pass "none of ${n} secret values appears in the drill output or the container logs" || fail "${hits} output/log line(s) contain a secret value"

echo "== result: ${FAILS} failure(s)"
[ "$FAILS" = 0 ]
