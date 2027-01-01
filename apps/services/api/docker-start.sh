#!/bin/sh
# API container start command — ADR-012 §4, SEC-001 Vector 1 (t_8ec891a1).
#
# 1. File modes. The database must be readable by the API user only:
#    `umask 077` makes every file this process tree creates 0600 and every
#    directory 0700 (pm.db on a fresh volume, its -journal/-wal/-shm, and any
#    copy a start-time step writes, such as an ADR-015 pre-migration backup).
#    A volume created by an older image still holds pm.db 0644 in a 0755
#    /data: both are tightened on every start, before anything opens them.
#    A chmod that fails (the directory is not owned by uid 10001, e.g. a
#    wrong bind mount) stops the container: it never serves from a database
#    other users can read.
#    Note: `docker exec` does NOT inherit this umask (it starts from the
#    daemon's 022). A file written into /data that way is still shielded by
#    the 0700 directory, but a tool meant to produce copies must set its own
#    umask or chmod.
# 2. Migrations first (with the ADR-015 §8 pre-migration snapshot); the server starts only if they succeed, so the
#    container never serves a half-migrated database. `exec` makes node PID 1,
#    so SIGTERM reaches the server's graceful shutdown.
set -eu

umask 077

case "${DATABASE_URL:-}" in
/*)
	data_dir=$(dirname "$DATABASE_URL")
	if ! chmod 0700 "$data_dir"; then
		echo "startup refused: cannot restrict ${data_dir} to mode 0700 (must be owned by uid $(id -u))" >&2
		exit 1
	fi
	for f in "$DATABASE_URL" "$DATABASE_URL-journal" "$DATABASE_URL-wal" "$DATABASE_URL-shm"; do
		if [ -e "$f" ] && ! chmod 0600 "$f"; then
			echo "startup refused: cannot restrict ${f} to mode 0600" >&2
			exit 1
		fi
	done
	;;
esac

# ADR-015 §7/§8 (t_41f1c1ec): the runner refuses a database newer than this
# build, deletes an expired pre-migration snapshot, and — only when a
# migration is pending on an existing database — takes the snapshot
# /data/pm.db.pre-migration-<schema tag> (0600 under this umask) before
# migrating. Any failure stops the start before the server runs.
node --import tsx src/migrate.ts --pre-migration-snapshot
exec node --import tsx src/index.ts
