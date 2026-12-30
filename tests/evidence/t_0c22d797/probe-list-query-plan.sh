#!/usr/bin/env bash
# QA-002d probe: query plan of GET /api/v1/resources (no ORDER BY) on the migrated schema.
set -euo pipefail
cd "$(dirname "$0")/../../.."
db="${TMPDIR:-/tmp}/qa-plan-$$.db"
for f in apps/services/api/migrations/0*.sql; do
  sed 's/--> statement-breakpoint//' "$f" | sqlite3 "$db"
done
echo "== EXPLAIN QUERY PLAN (list resources of one vault, not deleted) =="
sqlite3 "$db" "EXPLAIN QUERY PLAN SELECT * FROM resources WHERE vault_id = 'v' AND deleted_at IS NULL LIMIT 50 OFFSET 0;"
rm -f -- "$db"
