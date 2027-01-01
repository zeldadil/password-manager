#!/usr/bin/env bash
# t_148caf70 — QA verification of ADR-015 backup / restore (3 acceptance criteria),
# on top of the project's own drill (run-drill.sh). Runs against an export of a
# master commit (export.sh: only network / image tags differ from master) and
# the images that run-drill.sh built from that same export (pm-qa148-*).
#
#   AC1  two synthetic accounts (4 + 3 entries, all metadata fields), backup,
#        `down -v`, restore; canonical per-table digests of pm.db before the
#        backup, of the restored file and after the stack restarts must be equal
#        (sessions / refresh_tokens excepted: purged by design, ADR-015 §6);
#        through the API every account unlocks with the same master password and
#        lists exactly its entries, same metadata, same decrypted secrets.
#   AC2  the archive holds nothing in clear (no SQLite header, no e-mail, no
#        entry metadata, no secret, not compressible); the decrypted database
#        holds no master password, no clear entry secret, no UNWRAPPED vault key
#        (the raw key is known to this synthetic client), only the wrapped key
#        and ADR-010 ciphertext; a matrix of altered archives, a forged archive,
#        a wrong key and wrong identity inputs are all refused and create nothing.
#   AC3  the age private key (backup key) appears in no image (every layer of
#        the three images, config and history), no container log, no output of
#        this run, not on the data volume after restore, not in the backup dir.
#        The repository side is repo-scan.sh.
#
# Throw-away synthetic material only (AR-4); keys generated here, never printed
# (only a SHA-256 fingerprint), deleted on exit.
# Usage: bash qa-cycle.sh <commit> <absolute export dir> <absolute output file>
set -uo pipefail
REF=${1:?commit}
DIR=${2:?export dir}
OUT=${3:?output file}
HERE=$(cd "$(dirname "$0")" && pwd)
IP=$(hostname -I | awk '{print $1}')
PORT=18544
PROJECT=pm-qa148-cycle
BASE="https://${IP}:${PORT}"
WORK=$(mktemp -d)
ENV_FILE="$WORK/qa.env"
BDIR="$WORK/backups"
LOG="$WORK/run.txt"
FAILS=0
umask 077

bash "$HERE/export.sh" "$REF" "$DIR" >"$WORK/export.txt" 2>&1
cp "$HERE/qa-client.mts" "$DIR/deploy/smoke/qa-client.mts"
cd "$DIR"

compose() { docker compose -p "$PROJECT" --env-file "$ENV_FILE" "$@"; }
pmb() { COMPOSE_PROJECT_NAME="$PROJECT" COMPOSE_ENV_FILES="$ENV_FILE" bash deploy/backup/pm-backup.sh "$@"; }
in_backup() { compose --profile backup run --rm -T --no-deps "$@"; }
BACKUP_IMAGE=pm-qa148-backup:local
as_root_on_bdir() { docker run --rm -i --user 0 --network none -v "$BDIR:/b" --entrypoint sh "$BACKUP_IMAGE" "$@"; }
client() { NODE_TLS_REJECT_UNAUTHORIZED=0 PM_DRILL_BASE="$BASE" NODE_NO_WARNINGS=1 \
	pnpm --silent --filter @password-manager/api exec tsx "$DIR/deploy/smoke/qa-client.mts" "$@"; }
dump() { in_backup --entrypoint node backup - "$1" <"$HERE/dump.cjs" 2>&1; }
data_names() { in_backup --entrypoint sh backup -c 'cd /data && for f in * .[!.]*; do [ -e "$f" ] && echo "$f"; done; true' 2>/dev/null; }
pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; FAILS=$((FAILS + 1)); }
has() { grep -q -- "$1" <<<"$2"; }
archive_of() { sed -n 's/^\[backup\] archive: \([^ ]*\).*/\1/p' <<<"$1" | tail -n 1; }
sha_of() { sed -n 's/^\[backup\] SHA-256: \([0-9a-f]\{64\}\)$/\1/p' <<<"$1" | tail -n 1; }
digest_line() { sed -n "s/^$1  ALL but sessions\/refresh   sha256 \([0-9a-f]*\)$/\1/p" <<<"$2"; }

cleanup() {
	set +e
	compose --profile backup down -v --remove-orphans >/dev/null 2>&1
	[ -d "$BDIR" ] && as_root_on_bdir -c 'find /b -mindepth 1 -delete' >/dev/null 2>&1
	rm -rf "$WORK/img"
	rm -f "$WORK"/* 2>/dev/null
	rmdir "$BDIR" "$WORK" 2>/dev/null
}
# The caller redacts the host address in $OUT afterwards (tee may still flush here).
trap cleanup EXIT
exec > >(tee -a "$LOG" >"$OUT") 2>&1
cat "$WORK/export.txt"
echo "== QA t_148caf70 cycle, project ${PROJECT}, target https://<host-ip>:${PORT}"
echo "images: $(docker image inspect --format '{{.Id}}' pm-qa148-api:local) api / $(docker image inspect --format '{{.Id}}' "$BACKUP_IMAGE") backup / $(docker image inspect --format '{{.Id}}' pm-qa148-web:local) web"
echo "age in the backup image: $(docker run --rm --entrypoint age "$BACKUP_IMAGE" --version)"

# --- keys and env ---------------------------------------------------------------
docker run --rm --network none --entrypoint age-keygen "$BACKUP_IMAGE" >"$WORK/id1.txt" 2>/dev/null
docker run --rm --network none --entrypoint age-keygen "$BACKUP_IMAGE" >"$WORK/id2.txt" 2>/dev/null
PUB1=$(docker run --rm -i --network none --entrypoint age-keygen "$BACKUP_IMAGE" -y <"$WORK/id1.txt")
grep -h '^AGE-SECRET-KEY-1' "$WORK/id1.txt" >"$WORK/k1"
grep -h '^AGE-SECRET-KEY-1' "$WORK/id2.txt" >"$WORK/k2"
echo "backup key id1 fingerprint sha256(secret line) = $(sha256sum <"$WORK/k1" | awk '{print $1}') (value never printed)"
echo "wrong key  id2 fingerprint sha256(secret line) = $(sha256sum <"$WORK/k2" | awk '{print $1}')"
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
sed -n 's/^\(JWT_SECRET\|PRELOGIN_FAKE_KEY\)=//p' "$ENV_FILE" >"$WORK/envvals"

# --- AC1: stack, accounts, backup -------------------------------------------------
echo "== AC1.1 stack + two synthetic accounts"
if ! compose up -d --wait --wait-timeout 180 >/dev/null 2>&1; then
	compose ps -a; echo "FAIL  stack did not become healthy"; exit 1
fi
pass "stack healthy (fresh volume)"
client seed "$WORK/acctA.json" 4 || fail "seed A"
client seed "$WORK/acctB.json" 3 || fail "seed B"
client refresh "$WORK/acctA.json" || fail "refresh A"
client refresh "$WORK/acctB.json" || fail "refresh B"

echo "== AC1.2 canonical digest before the backup (api running), backup, digest again"
d0=$(dump before); echo "$d0"
out=$(pmb backup 2>&1) && rc=0 || rc=$?
echo "$out"
A1=$(archive_of "$out"); S1=$(sha_of "$out")
[ "$rc" = 0 ] && [ -n "$A1" ] && [ -n "$S1" ] && pass "backup → ${A1}, SHA-256 ${S1} (recorded by QA off the backup dir)" || fail "backup rc=${rc}"
d1=$(dump after-backup); echo "$d1"
[ "$(digest_line before "$d0")" = "$(digest_line after-backup "$d1")" ] && pass "backup did not change the live database" || fail "live database changed by the backup"

# --- AC2: archive content -------------------------------------------------------------
echo "== AC2.1 what the archive holds"
as_root_on_bdir -c "cat '/b/${A1}'" >"$WORK/raw.age"
echo "archive size $(wc -c <"$WORK/raw.age") bytes"
[ "$(head -c 21 "$WORK/raw.age")" = "age-encryption.org/v1" ] && pass "age v1 format" || fail "not an age v1 file"
stanzas=$(head -c 400 "$WORK/raw.age" | LC_ALL=C grep -a -c '^-> X25519 ' || true)
[ "$stanzas" = 1 ] && pass "one X25519 recipient stanza (public-key encryption to PM_BACKUP_RECIPIENT)" || fail "recipient stanzas: ${stanzas}"
grep -q -a -F "SQLite format 3" "$WORK/raw.age" && fail "clear SQLite header in the archive" || pass "no clear SQLite header"
for w in CREATE users resources vault_key refresh_tokens example.test qa148; do
	grep -q -a -F -- "$w" "$WORK/raw.age" && fail "archive contains the clear string '${w}'" || pass "archive: no clear '${w}'"
done
client scan archive "$WORK/raw.age" "$WORK/acctA.json" "$WORK/acctB.json"
gz=$(gzip -9 -c "$WORK/raw.age" | wc -c); raw=$(wc -c <"$WORK/raw.age")
awk -v g="$gz" -v r="$raw" 'BEGIN{exit !(g >= r * 0.99)}' && pass "archive incompressible (gzip -9: ${gz} / ${raw} bytes) — ciphertext, no clear structure" || fail "archive compresses: ${gz}/${raw}"
grep -q -a -F -f "$WORK/k1" "$WORK/raw.age" && fail "private key inside the archive" || pass "private key not inside the archive"
grep -q -a -F -f "$WORK/envvals" "$WORK/raw.age" && fail ".env value in the archive" || pass "no .env value in the archive"

echo "== AC2.2 what the decrypted database holds (offline decryption with the private key)"
as_root_on_bdir -c "age -d -i - '/b/${A1}' | gunzip" <"$WORK/id1.txt" >"$WORK/plain.db"
[ "$(head -c 15 "$WORK/plain.db")" = "SQLite format 3" ] && pass "decrypts to a SQLite database ($(wc -c <"$WORK/plain.db") bytes)" || fail "decrypted content is not SQLite"
client scan plaindb "$WORK/plain.db" "$WORK/acctA.json" "$WORK/acctB.json"
grep -q -a -F -f "$WORK/envvals" "$WORK/plain.db" && fail ".env value in the decrypted database" || pass "no .env value in the decrypted database"
grep -q -a -F -f "$WORK/k1" "$WORK/plain.db" && fail "private key in the decrypted database" || pass "private key not in the decrypted database"
rm -f "$WORK/plain.db"

# --- loss ---------------------------------------------------------------------------
echo "== AC1.3 simulated loss: down -v"
compose down -v >/dev/null 2>&1
[ -z "$(docker volume ls -q --filter "name=^${PROJECT}_pm_data$")" ] && pass "pm_data volume deleted" || fail "pm_data still exists"

# --- AC2.3 refusal matrix -------------------------------------------------------------
echo "== AC2.3 refusals (each must exit 1 and create nothing in the fresh volume)"
mutate() { # $1 = output name, $2 = JS body on `buf` (copy of the genuine archive)
	docker run --rm --user 0 --network none -v "$BDIR:/b" --entrypoint node "$BACKUP_IMAGE" -e "
const fs = require('fs');
let buf = fs.readFileSync('/b/${A1}');
${2}
fs.writeFileSync('/b/${1}', buf);
fs.chownSync('/b/${1}', 10001, 10001);"
}
own_sha() { as_root_on_bdir -c "sha256sum '/b/$1'" | awk '{print $1}'; }
refuse() { # $1 label, $2 archive, $3 sha, $4 identity file, $5 expected message
	local o r left
	o=$(pmb restore --archive "$2" --identity "$4" --expect-sha256 "$3" 2>&1) && r=0 || r=$?
	echo "$o" | sed 's/^/    /'
	left=$(data_names)
	if [ "$r" = 1 ] && has "$5" "$o" && [ -z "$left" ]; then pass "$1 → refused ('$5'), volume empty"; else fail "$1 → rc=${r}, expected '$5', volume: $(tr '\n' ' ' <<<"$left")"; fi
}
hdr_end=$(LC_ALL=C grep -a -b -o -m1 -- '^--- ' "$WORK/raw.age" | head -n 1 | cut -d: -f1)
echo "header ends at byte ${hdr_end}"
mutate t-hdr-version.db.age "buf[19] ^= 0x01;"                                   # 'age-encryption.org/v1' → v0
mutate t-hdr-stanza.db.age "const i = buf.indexOf('-> X25519 ') + 12; buf[i] ^= 0x01;" # recipient share
mutate t-hdr-mac.db.age "buf[${hdr_end} + 6] ^= 0x01;"                           # header MAC
mutate t-payload-first.db.age "buf[buf.indexOf('\n', ${hdr_end}) + 20] ^= 0x01;" # first payload chunk (after nonce)
mutate t-payload-last.db.age "buf[buf.length - 2] ^= 0x01;"                      # last chunk tag
mutate t-truncated.db.age "buf = buf.subarray(0, buf.length - 1024);"
mutate t-appended.db.age "buf = Buffer.concat([buf, Buffer.alloc(64, 0x41)]);"
mutate t-empty.db.age "buf = Buffer.alloc(0);"
refuse "wrong --expect-sha256, genuine archive" "$A1" "${S1:0:63}$([ "${S1:63:1}" = 0 ] && echo 1 || echo 0)" "$WORK/id1.txt" "SHA-256 mismatch"
for t in t-hdr-version t-hdr-stanza t-hdr-mac t-payload-first t-payload-last t-truncated t-appended t-empty; do
	refuse "${t} with the recorded SHA-256" "${t}.db.age" "$S1" "$WORK/id1.txt" "SHA-256 mismatch"
	refuse "${t} with its OWN SHA-256 (age must refuse)" "${t}.db.age" "$(own_sha "${t}.db.age")" "$WORK/id1.txt" "age could not decrypt"
done
# Forged archive: a valid age file to the same public recipient, holding a real
# SQLite database (anyone with the .env public key can make one, ADR-015 §3).
docker run --rm --user 0 --network none -v "$BDIR:/b" --entrypoint sh "$BACKUP_IMAGE" -c "
cd /tmp && node -e \"const D=require('/app/apps/services/api/node_modules/better-sqlite3'); const d=new D('/tmp/f.db'); d.exec('CREATE TABLE forged(x)'); d.close();\" &&
gzip -c /tmp/f.db | age -r '${PUB1}' -o /b/forged.db.age && chown 10001:10001 /b/forged.db.age"
refuse "forged archive (valid age to the same recipient) with the recorded SHA-256" forged.db.age "$S1" "$WORK/id1.txt" "SHA-256 mismatch"
refuse "wrong private key (id2)" "$A1" "$S1" "$WORK/id2.txt" "age could not decrypt"
echo "$PUB1" >"$WORK/pub-as-identity.txt"
refuse "public key given as identity" "$A1" "$S1" "$WORK/pub-as-identity.txt" "age could not decrypt"
: >"$WORK/empty-identity.txt"
refuse "empty identity file" "$A1" "$S1" "$WORK/empty-identity.txt" "age could not decrypt"
o=$(pmb restore --archive "$A1" --identity "$WORK/does-not-exist" --expect-sha256 "$S1" 2>&1) && r=0 || r=$?
[ "$r" = 1 ] && has "identity file not found" "$o" && pass "missing identity file → refused" || fail "missing identity rc=${r}: ${o}"

# --- AC1.4 restore and compare -----------------------------------------------------------
echo "== AC1.4 restore into the fresh volume, compare"
out=$(pmb restore --archive "$A1" --identity "$WORK/id1.txt" --expect-sha256 "$S1" 2>&1) && rc=0 || rc=$?
echo "$out"
[ "$rc" = 0 ] && pass "restore rc=0" || fail "restore rc=${rc}"
d2=$(dump restored); echo "$d2"
[ "$(digest_line before "$d0")" = "$(digest_line restored "$d2")" ] && pass "restored file: every table except sessions/refresh_tokens identical to before the backup (canonical digest $(digest_line restored "$d2"))" || fail "restored file differs from before the backup"
for t in sessions refresh_tokens; do
	has "restored  table ${t} *rows    0 " "$d2" && pass "restored ${t}: 0 rows (ADR-015 §6 purge)" || fail "restored ${t} not empty"
done
sch0=$(sed -n 's/^before  schema.*sha256 //p' <<<"$d0"); sch2=$(sed -n 's/^restored  schema.*sha256 //p' <<<"$d2")
[ "$sch0" = "$sch2" ] && pass "schema identical (tables + indexes)" || fail "schema differs"
compose up -d --wait --wait-timeout 180 >/dev/null 2>&1 && pass "stack healthy on the restored volume" || fail "stack not healthy after restore"
d3=$(dump after-start); echo "$d3"
[ "$(digest_line before "$d0")" = "$(digest_line after-start "$d3")" ] && pass "after API start (no migration pending): still identical" || fail "database changed at API start"
client verify "$WORK/acctA.json" --refresh-refused || fail "verify A"
client verify "$WORK/acctB.json" --refresh-refused || fail "verify B"

# --- AC3: the backup key is nowhere ------------------------------------------------------------
echo "== AC3 the age private key: data volume, backup dir, logs, outputs, images"
cat "$WORK/k1" "$WORK/k2" >"$WORK/keys"
echo "AGE-SECRET-KEY-" >"$WORK/keypat"
in_backup --entrypoint sh backup -c 'cd /data && cat * .[!.]* 2>/dev/null; true' >"$WORK/data-all.bin" 2>/dev/null
echo "data volume after restore: $(data_names | tr '\n' ' ')"
grep -q -a -F -f "$WORK/keypat" "$WORK/data-all.bin" && fail "an age private key on the data volume" || pass "no age private key on the data volume ($(wc -c <"$WORK/data-all.bin") bytes scanned)"
as_root_on_bdir -c 'cat /b/*' >"$WORK/bdir-all.bin" 2>/dev/null
grep -q -a -F -f "$WORK/keypat" "$WORK/bdir-all.bin" && fail "an age private key in PM_BACKUP_DIR" || pass "no age private key in PM_BACKUP_DIR ($(as_root_on_bdir -c 'ls -1 /b' | wc -l) files)"
compose logs --no-color >"$WORK/compose-logs.txt" 2>&1
echo "container logs: $(wc -l <"$WORK/compose-logs.txt") lines"
n=$(cat "$WORK/compose-logs.txt" | grep -c -a -F -f "$WORK/keypat" || true)
[ "$n" = 0 ] && pass "no age private key (secret-key prefix) in the container logs" || fail "${n} log line(s) with a private key"
cp "$LOG" "$WORK/run-so-far.txt"
n=$(grep -c -a -F -f "$WORK/keypat" "$WORK/run-so-far.txt" || true)
[ "$n" = 0 ] && pass "no age private key in this run's output ($(wc -l <"$WORK/run-so-far.txt") lines: backup, restore, refusals)" || fail "${n} output line(s) with a private key"
jq -r '.masterPassword, .refreshToken, .vaultKeyRaw, (.entries[] | .secret)' "$WORK/acctA.json" "$WORK/acctB.json" >"$WORK/acctsecrets"
cat "$WORK/envvals" >>"$WORK/acctsecrets"
n=$(cat "$WORK/run-so-far.txt" "$WORK/compose-logs.txt" | grep -c -a -F -f "$WORK/acctsecrets" || true)
[ "$n" = 0 ] && pass "no account secret / .env value in the output or the logs ($(wc -l <"$WORK/acctsecrets") values)" || fail "${n} line(s) with an account secret or .env value"

mkdir -p "$WORK/img"
# Run 2 (after classify-image-hits.sh / locate-full-key.sh on run 1): the repo's
# .gitleaks.toml has no age rule — recorded as a FINDING (guard gap, follow-up
# card), not as an AC3 failure: AC3 asks whether the key IS in the repo, which
# repo-scan.sh answers from the history itself.
mkdir -p "$WORK/glctl"
cp "$WORK/k2" "$WORK/glctl/id.txt"
gitleaks detect --no-git --source "$WORK/glctl" -c "$DIR/.gitleaks.toml" --redact --no-banner \
	--report-format json --report-path "$WORK/glctl.json" >/dev/null 2>&1
rules=$(jq -r '[.[].RuleID] | unique | join(",")' "$WORK/glctl.json")
gitleaks detect --no-git --source "$WORK/glctl" --redact --no-banner \
	--report-format json --report-path "$WORK/glctl2.json" >/dev/null 2>&1
rules2=$(jq -r '[.[].RuleID] | unique | join(",")' "$WORK/glctl2.json")
if has 'age' "$rules"; then pass "gitleaks with the repo config flags a real age private key (${rules})"
else echo "FINDING  the repo's .gitleaks.toml does NOT flag a real age private key (rules: '${rules}'); gitleaks' default config does ('${rules2}') — CI secret-scan would not stop a committed backup key"; fi
rm -rf "$WORK/glctl" "$WORK/glctl.json" "$WORK/glctl2.json"
FULL='AGE-SECRET-KEY-1[02-9ACDEFGHJKLMNPQRSTUVWXYZ]{58}'
# The one full-shape key in age-keygen's own --help example (Debian age 1.1.1,
# /usr/bin/age-keygen, see full-key-location.txt): published, not a secret.
UPSTREAM_EXAMPLE=b3571d478999b981716036d9e624f7965d8e1748c991ed3eefe1aca14ff97bb8
blobs() { # $1 dir → every blob's bytes, gzip ones decompressed, on stdout
	local f
	while IFS= read -r -d '' f; do
		if [ "$(head -c 2 "$f" | od -An -tx1 | tr -d ' ')" = 1f8b ]; then zcat "$f"; else cat "$f"; fi
		echo
	done < <(find "$1" -type f -print0)
}
image_check() { # $1 label, $2 dir
	local own full others prefix
	blobs "$2" >"$WORK/img.bin"
	own=$(grep -c -a -F -f "$WORK/keys" "$WORK/img.bin" || true)
	prefix=$(grep -o -a -F -f "$WORK/keypat" "$WORK/img.bin" | wc -l)
	grep -o -a -E -- "$FULL" "$WORK/img.bin" | sort -u | while IFS= read -r k; do printf '%s' "$k" | sha256sum | awk '{print $1}'; done >"$WORK/fps"
	full=$(wc -l <"$WORK/fps")
	others=$(grep -v -x -F "$UPSTREAM_EXAMPLE" "$WORK/fps" | wc -l)
	rm -f "$WORK/img.bin"
	[ "$own" = 0 ] && pass "$1: neither this run's backup key nor the wrong key is in it" || fail "$1: ${own} occurrence(s) of this run's keys"
	[ "$others" = 0 ] && pass "$1: ${full} distinct full-shape age key(s), none but age-keygen's published --help example (${prefix} prefix literal(s): age binaries / archive.ts refusal code)" || fail "$1: ${others} unexplained full-shape age key(s): $(tr '\n' ' ' <"$WORK/fps")"
}
# Positive control: a key inside a gzip'ed tar layer must be seen by both checks.
mkdir -p "$WORK/img/ctl"
cp "$WORK/k2" "$WORK/img/ctl/key.txt"
tar -C "$WORK/img/ctl" -c key.txt | gzip >"$WORK/img/layer.tar.gz"
rm -rf "$WORK/img/ctl"
ctl=$(image_check "positive control (wrong key in a gzip'ed layer)" "$WORK/img")
echo "$ctl" | sed 's/^/    control→ /'
[ "$(grep -c '^FAIL' <<<"$ctl")" = 2 ] && pass "image checks positive control: both checks fire on a planted key" || fail "image checks control did not fire twice"
for im in pm-qa148-api:local "$BACKUP_IMAGE" pm-qa148-web:local; do
	rm -rf "$WORK/img"/*
	docker save "$im" | tar -x -C "$WORK/img"
	image_check "image ${im} ($(find "$WORK/img" -type f | wc -l) blobs: layers, config, manifests)" "$WORK/img"
	envs=$(docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$im" | grep -i -E 'AGE|BACKUP|SECRET|KEY' || true)
	[ -z "$envs" ] && pass "image ${im}: no AGE/BACKUP/SECRET/KEY variable in Config.Env" || fail "image ${im} env: ${envs}"
	hist=$(docker history --no-trunc --format '{{.CreatedBy}}' "$im" | grep -c -F -- 'AGE-SECRET-KEY' || true)
	[ "$hist" = 0 ] && pass "image ${im}: no private key in the build history" || fail "image ${im} history: ${hist}"
done

echo "== result: ${FAILS} failure(s)"
