#!/usr/bin/env bash
# t_6c134a63 — negative controls for GET /api/v1/resources?filter[tag]=<tagId>.
#
# Each mutant breaks one guarantee in src/, runs the filter-tag integration
# suite (+ the two unit files), and records whether the suite went red
# (KILLED) or stayed green (SURVIVED). src/ is restored from a backup after
# every mutant and diffed at the end.
#
# Usage (from anywhere):  bash tests/evidence/t_6c134a63/mutants.sh <abs-output-file>
set -u
OUT="${1:?absolute output path required}"
HERE="$(cd "$(dirname "$0")" && pwd)"
API="$HERE/../../../apps/services/api"
cd "$API"
BACKUP="${TMPDIR:-/tmp}/t_6c134a63-src-$$"
cp -r src "$BACKUP"

R=src/routes/resources.ts
Q=src/middleware/query-parse.ts
TESTS="tests/resources-filter-tag.test.ts tests/query.test.ts tests/resources-helpers.test.ts"

declare -a NAMES SEDS FILES
add() { NAMES+=("$1"); FILES+=("$2"); SEDS+=("$3"); }

# M1 — the required negative control: the filter is parsed but IGNORED.
add "M1 filter ignored (tag condition never pushed)" "$R" \
  's|if (tagId !== null) conditions.push(buildTagCondition(vault.id, tagId));|/* M1 */|'
# M2 — no UUID validation: any value goes to the query.
add "M2 uuid check removed" "$R" \
  's|if (!UUID_V4_CANONICAL.test(value)) {|if (false) {|'
# M3 — tag REPLACES search instead of ANDing with it.
add "M3 search dropped when a tag is present (OR-ish)" "$R" \
  's|if (searchClause) conditions.push|if (searchClause \&\& tagId === null) conditions.push|'
# M4 — tag-side vault guard removed from the subquery.
add "M4 tags.vaultId guard removed" "$R" \
  's|eq(resourceTags.tagId, tagId), eq(tags.vaultId, vaultId), isNull(tags.deletedAt)|eq(resourceTags.tagId, tagId), isNull(tags.deletedAt)|'
# M5 — soft-deleted tag guard removed from the subquery.
add "M5 tags.deletedAt guard removed" "$R" \
  's|eq(resourceTags.tagId, tagId), eq(tags.vaultId, vaultId), isNull(tags.deletedAt)|eq(resourceTags.tagId, tagId), eq(tags.vaultId, vaultId)|'
# M6 — repeated tag filters silently accepted (first one wins).
add "M6 repeated tag filters accepted" "$R" \
  's|if (tagClauses.length > 1) {|if (false) {|'
# M7 — parser drops an empty tag value (filter[tag]= becomes unfiltered).
add "M7 parser drops empty tag value" "$Q" \
  "s|return { field, operator: 'eq', value: rest.trim(), raw };|if (rest.trim().length === 0) return null; return { field, operator: 'eq', value: rest.trim(), raw };|"
# M8 — parser drops the tag clause altogether (master behaviour).
add "M8 parser has no tag virtual field" "$Q" \
  "s|if (field === 'tag') {|if (false) {|"

: > "$OUT"
echo "t_6c134a63 mutants — $(date -u +%Y-%m-%dT%H:%M:%SZ) — HEAD $(git rev-parse --short HEAD)" >> "$OUT"
for i in "${!NAMES[@]}"; do
  cp -r "$BACKUP/." src/
  sed -i "${SEDS[$i]}" "${FILES[$i]}"
  if cmp -s "${FILES[$i]}" "$BACKUP/${FILES[$i]#src/}"; then
    echo "${NAMES[$i]}: SED DID NOT APPLY (script bug)" | tee -a "$OUT"; continue
  fi
  LOG="$(npx vitest run $TESTS 2>&1)"
  SUMMARY="$(printf '%s\n' "$LOG" | grep -E '^ +Tests ' | tail -1 | sed 's/^ *//')"
  if printf '%s\n' "$LOG" | grep -qE '^ +Tests .*failed'; then
    echo "${NAMES[$i]}: KILLED — $SUMMARY" | tee -a "$OUT"
    printf '%s\n' "$LOG" | grep -E '^ +(×|✗)' | sed 's/^/    /' | head -12 >> "$OUT"
  else
    echo "${NAMES[$i]}: SURVIVED — $SUMMARY" | tee -a "$OUT"
  fi
done
cp -r "$BACKUP/." src/
if diff -r "$BACKUP" src > /dev/null; then echo "src restored: OK" | tee -a "$OUT"; else echo "src restored: DIFF!" | tee -a "$OUT"; fi
LOG="$(npx vitest run $TESTS 2>&1)"
echo "unmutated: $(printf '%s\n' "$LOG" | grep -E '^ +Tests ' | tail -1 | sed 's/^ *//')" | tee -a "$OUT"
