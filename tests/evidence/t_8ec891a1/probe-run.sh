#!/usr/bin/env bash
# Extra probes for t_8ec891a1, run against the API image built from the branch.
# Usage: bash probe-run.sh <api-image-tag>
#   P1  SQLite side files (-journal, -wal, -shm) take the mode of pm.db (0600)
#       even when the writing process has a loose umask (022, like
#       `docker exec`): WAL mode is forced on a copy of a fresh database.
#   P2  Startup on a /data the API user does not own (root-owned 0755
#       directory mounted over /data) is refused with a clear message, the
#       server never starts.
#   P3  read_only root filesystem + tmpfs /tmp, as in compose.yaml: the start
#       command still works (exit on missing JWT_SECRET proves it reached the
#       server, after umask/chmod/migrations).
set -uo pipefail
IMG=$1
VOL="pm-t8ec-probe-$$"

echo "== P1 side-file modes under umask 022"
docker volume create "$VOL" >/dev/null
# First start creates /data/pm.db through the real start command (migrations
# run, then the server refuses: no secrets) — the volume keeps the database.
docker run --name "pm-t8ec-p1a-$$" --read-only --tmpfs /tmp -v "$VOL:/data" "$IMG" >/dev/null 2>&1
docker run --name "pm-t8ec-p1b-$$" --read-only --tmpfs /tmp -v "$VOL:/data" --entrypoint sh "$IMG" -c '
umask 022
node -e "
const D = require(\"better-sqlite3\");
const d = new D(\"/data/pm.db\");
d.pragma(\"journal_mode = WAL\");
d.exec(\"CREATE TABLE IF NOT EXISTS probe (x INTEGER)\");
d.prepare(\"INSERT INTO probe VALUES (1)\").run();
const fs = require(\"fs\");
for (const f of [\"/data\", \"/data/pm.db\", \"/data/pm.db-wal\", \"/data/pm.db-shm\"]) {
  const s = fs.statSync(f);
  console.log((s.mode & 0o777).toString(8), s.uid + \":\" + s.gid, f);
}
d.pragma(\"journal_mode = DELETE\");
d.close();
"
umask'
echo "== P2 /data not owned by uid 10001"
W=$(mktemp -d)
chmod 0755 "$W"
docker run --name "pm-t8ec-p2-$$" --read-only --tmpfs /tmp -v "$W:/data" -e JWT_SECRET=x -e PRELOGIN_FAKE_KEY=x "$IMG"
echo "exit $?"
echo "== P3 read-only root fs, no secrets: reaches the server's own refusal"
docker run --name "pm-t8ec-p3-$$" --read-only --tmpfs /tmp -v "$VOL:/data" "$IMG" 2>&1 | grep -E 'migrate|startup refused' | head -n 3
docker container rm -f "pm-t8ec-p1a-$$" "pm-t8ec-p1b-$$" "pm-t8ec-p2-$$" "pm-t8ec-p3-$$" >/dev/null 2>&1
docker volume rm "$VOL" >/dev/null
rmdir "$W"
