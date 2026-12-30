#!/usr/bin/env bash
# t_86bf8a0d negative control: each mutant weakens the list ORDER BY in
# apps/services/api/src/routes/resources.ts; the integration test file
# tests/resources-list-order.test.ts must go RED for every one of them.
#
# Usage: bash tests/evidence/t_86bf8a0d/mutants.sh /ABSOLUTE/path/to/output.txt [runs-per-mutant]
set -u
OUT="${1:?absolute output path required}"
RUNS="${2:-1}"
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
API="$ROOT/apps/services/api"
SRC="$API/src/routes/resources.ts"
BACKUP="${TMPDIR:-/tmp}/t_86bf8a0d-resources-$$.ts"
cp "$SRC" "$BACKUP"
trap 'cp "$BACKUP" "$SRC"' EXIT

ORIG='orderBy: \[sql`\${resources.name} COLLATE NOCASE ASC`, asc(resources.id)\],'
declare -a NAMES=(
  "M1 no ORDER BY (master behaviour)"
  "M2 name only, no id tie-breaker"
  "M3 BINARY collation (COLLATE NOCASE dropped)"
  "M4 id DESC tie-breaker"
  "M5 name DESC"
  "M6 order by id only"
  "M7 order by created_at, id"
)
declare -a SUBS=(
  ''
  'orderBy: [sql`${resources.name} COLLATE NOCASE ASC`],'
  'orderBy: [sql`${resources.name} ASC`, asc(resources.id)],'
  'orderBy: [sql`${resources.name} COLLATE NOCASE ASC`, sql`${resources.id} DESC`],'
  'orderBy: [sql`${resources.name} COLLATE NOCASE DESC`, asc(resources.id)],'
  'orderBy: [asc(resources.id)],'
  'orderBy: [asc(resources.createdAt), asc(resources.id)],'
)

: > "$OUT"
echo "t_86bf8a0d mutants — $(date -u +%FT%TZ) — runs per mutant: $RUNS" >> "$OUT"
cd "$API" || exit 2
echo "== baseline (unmutated) ==" >> "$OUT"
npx vitest run tests/resources-list-order.test.ts 2>&1 | grep -E "Tests " >> "$OUT"

for i in "${!NAMES[@]}"; do
  cp "$BACKUP" "$SRC"
  REPL="${SUBS[$i]}"
  # escape for sed replacement: & / \ and |
  ESC=$(printf '%s' "$REPL" | sed -e 's/[&|\\]/\\&/g')
  sed -i "s|$ORIG|$ESC|" "$SRC"
  if cmp -s "$BACKUP" "$SRC"; then
    echo "== ${NAMES[$i]}: SED DID NOT APPLY ==" >> "$OUT"; continue
  fi
  killed=0
  for r in $(seq 1 "$RUNS"); do
    if npx vitest run tests/resources-list-order.test.ts > "${BACKUP}.log" 2>&1; then :; else killed=$((killed+1)); fi
  done
  summary=$(grep -E "Tests " "${BACKUP}.log" | tail -1)
  echo "== ${NAMES[$i]}: killed $killed/$RUNS — last run: $summary ==" >> "$OUT"
done

cp "$BACKUP" "$SRC"
if cmp -s "$BACKUP" "$SRC"; then echo "src restored: OK" >> "$OUT"; else echo "src restored: FAILED" >> "$OUT"; fi
cat "$OUT"
