#!/usr/bin/env bash
# t_86bf8a0d: query plan of the list query before (no ORDER BY) and after
# (ORDER BY name COLLATE NOCASE, id) on a DB built from the real migrations.
# Usage: bash tests/evidence/t_86bf8a0d/probe-query-plan.sh
set -eu
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
MIG="$ROOT/apps/services/api/migrations"
DB="${TMPDIR:-/tmp}/t_86bf8a0d-plan-$$.db"
for f in "$MIG"/*.sql; do sed 's/--> statement-breakpoint//' "$f" | sqlite3 "$DB"; done
echo "== before (master): no ORDER BY =="
sqlite3 "$DB" "EXPLAIN QUERY PLAN SELECT * FROM resources WHERE vault_id = 'v' AND deleted_at IS NULL LIMIT 50 OFFSET 0;"
echo "== after (t_86bf8a0d): ORDER BY name COLLATE NOCASE ASC, id ASC =="
sqlite3 "$DB" "EXPLAIN QUERY PLAN SELECT * FROM resources WHERE vault_id = 'v' AND deleted_at IS NULL ORDER BY name COLLATE NOCASE ASC, id ASC LIMIT 50 OFFSET 0;"
rm -f "$DB"
