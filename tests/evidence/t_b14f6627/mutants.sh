#!/usr/bin/env bash
# t_b14f6627 — mutation check for the new prelogin/unlock pins.
# Usage: bash tests/evidence/t_b14f6627/mutants.sh <ABSOLUTE output file>
# Each mutant: back up src to a unique dir → sed → run the 4 suites → restore.
# A mutant is KILLED when vitest exits non-zero. Lines starting with "  ×"/"FAIL"
# name the tests that caught it.
set -u
OUT="${1:?absolute output path required}"
API="$(cd "$(dirname "$0")/../../../apps/services/api" && pwd)"
cd "$API"
BACKUP="${TMPDIR:-/tmp}/b14f-src-$$"
cp -r src "$BACKUP"

SUITES="tests/auth/prelogin.test.ts tests/auth/prelogin-unit.test.ts tests/auth/unlock.test.ts tests/auth/unlock-body.unit.test.ts"

# id | file | sed expression | description
MUTANTS=(
  "Q9|src/auth/prelogin.ts|s/return rows.find((row) => row.email === identifier) ?? rows\[0\];/return rows[rows.length - 1];/|pickIdentifiedUser returns the LAST row (QA Q9)"
  "Q9b|src/auth/prelogin.ts|s/return rows.find((row) => row.email === identifier) ?? rows\[0\];/return rows[0];/|pickIdentifiedUser drops the email precedence (first row)"
  "Q9-prelogin|src/auth/prelogin.ts|s/  return pickIdentifiedUser(rows, identifier);/  return rows[rows.length - 1];/|prelogin findUser bypasses pickIdentifiedUser (last row)"
  "Q9-unlock|src/auth/verify-proof.ts|s/const user = pickIdentifiedUser(rows, identifier);/const user = rows[rows.length - 1];/|unlock verify-proof bypasses pickIdentifiedUser (last row)"
  "Q14|src/auth/prelogin.ts|s/MAX_IDENTIFIER_LENGTH = 320;/MAX_IDENTIFIER_LENGTH = 254;/|MAX_IDENTIFIER_LENGTH = 254 (QA Q14)"
  "Q14b|src/auth/prelogin.ts|s/MAX_IDENTIFIER_LENGTH = 320;/MAX_IDENTIFIER_LENGTH = 321;/|MAX_IDENTIFIER_LENGTH = 321 (off by one, upward)"
  "Q10|src/auth/prelogin.ts|s/return identifier.trim().toLowerCase();/return identifier.trim().toLowerCase().normalize('NFKC');/|normalizeIdentifier adds NFKC (QA Q10)"
  "Q10b|src/auth/prelogin.ts|s/return identifier.trim().toLowerCase();/return identifier.normalize('NFC').trim().toLowerCase();/|normalizeIdentifier adds NFC"
)

: > "$OUT"
echo "# t_b14f6627 mutation run — $(date -u +%FT%TZ) — base $(git rev-parse --short HEAD)" >> "$OUT"
for m in "${MUTANTS[@]}"; do
  IFS='|' read -r id file expr desc <<< "$m"
  sed -i "$expr" "$file"
  if diff -q "$BACKUP/${file#src/}" "$file" > /dev/null; then
    echo "## $id — SED DID NOT APPLY ($desc)" >> "$OUT"
    continue
  fi
  echo "## $id — $desc" >> "$OUT"
  diff -u "$BACKUP/${file#src/}" "$file" | sed -n '3,$p' | grep '^[-+]' >> "$OUT"
  npx vitest run $SUITES > "$OUT.tmp" 2>&1
  rc=$?
  grep -E '^\s+(×|✗)|FAIL |Tests +[0-9]' "$OUT.tmp" | sed 's/\x1b\[[0-9;]*m//g' >> "$OUT"
  if [ $rc -ne 0 ]; then echo "=> KILLED (vitest exit $rc)" >> "$OUT"; else echo "=> SURVIVED" >> "$OUT"; fi
  echo >> "$OUT"
  cp "$BACKUP/${file#src/}" "$file"
done
rm -f "$OUT.tmp"
# Final guard: src must be identical to the backup.
if diff -r "$BACKUP" src > /dev/null; then echo "src restored: identical to backup" >> "$OUT"; else echo "!! src NOT restored" >> "$OUT"; fi
