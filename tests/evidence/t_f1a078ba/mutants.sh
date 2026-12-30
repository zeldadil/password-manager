#!/usr/bin/env bash
# t_f1a078ba — negative controls for ADR-008 C §12 (identifier hygiene).
# Each mutant removes or weakens ONE rule in src, runs the two C §12 suites,
# records PASS (mutant survived) / FAIL (mutant killed), then restores src.
# Usage: bash tests/evidence/t_f1a078ba/mutants.sh <absolute-output-file>
set -u
OUT="${1:?absolute output path required}"
API="$(cd "$(dirname "$0")/../../.." && pwd)/apps/services/api"
cd "$API" || exit 2
BK="${TMPDIR:-/tmp}/c12-src-backup-$$"
cp -r src "$BK"
RB=src/auth/register-body.ts
PL=src/auth/prelogin.ts
SUITES="tests/auth/identifier-hygiene.unit.test.ts tests/auth/identifier-hygiene.test.ts"

run() {
  local name="$1" file="$2" expr="$3"
  cp "$BK/${file#src/}" "$file"
  sed -i "$expr" "$file"
  if cmp -s "$BK/${file#src/}" "$file"; then
    echo "$name | NOT APPLIED (sed matched nothing)" >> "$OUT"; return
  fi
  local log; log="$(npx vitest run $SUITES 2>&1)"
  local failed; failed="$(printf '%s\n' "$log" | grep -E '^ +Tests ' | head -1 | sed 's/^ *//')"
  if printf '%s\n' "$log" | grep -qE 'Tests .*failed'; then
    echo "$name | KILLED | $failed" >> "$OUT"
  else
    echo "$name | SURVIVED | $failed" >> "$OUT"
  fi
  cp "$BK/${file#src/}" "$file"
}

: > "$OUT"
echo "mutant | outcome | vitest summary ($SUITES)" >> "$OUT"
run "M1 email not trimmed"                 $RB 's/const email = normalizeRegisterIdentity(raw.email);/const email = raw.email.toLowerCase();/'
run "M2 email not lowercased"              $RB 's/const email = normalizeRegisterIdentity(raw.email);/const email = raw.email.trim();/'
run "M3 username not trimmed"              $RB 's/const username = normalizeRegisterIdentity(raw.username);/const username = raw.username.toLowerCase();/'
run "M4 username not lowercased"           $RB 's/const username = normalizeRegisterIdentity(raw.username);/const username = raw.username.trim();/'
run "M5 '@' in username allowed"           $RB "/if (username.includes('@'))/d"
run "M6 email length rule removed"         $RB 's/if (email.length > MAX_EMAIL_LENGTH)/if (false)/'
run "M7 email limit 255 (off by one)"      $RB 's/MAX_EMAIL_LENGTH = 254;/MAX_EMAIL_LENGTH = 255;/'
run "M8 email length on untrimmed input"   $RB 's/if (email.length > MAX_EMAIL_LENGTH)/if (raw.email.length > MAX_EMAIL_LENGTH)/'
run "M9 username length on untrimmed"      $RB 's/if (username.length < 3 || username.length > 32)/if (raw.username.length < 3 || raw.username.length > 32)/'
run "M10 vaultKeyEncrypted size unchecked" $RB "s/if (bytes.length !== REGISTER_SIZES\[field\])/if (field !== 'vaultKeyEncrypted' \&\& bytes.length !== REGISTER_SIZES[field])/"
run "M11 vaultKeyEncrypted size 48"        $RB 's/^  vaultKeyEncrypted: 32,/  vaultKeyEncrypted: 48,/'
run "M12 lookup not lowercased"            $PL 's/return identifier.trim().toLowerCase();/return identifier.trim();/'
run "M13 lookup not trimmed"               $PL 's/return identifier.trim().toLowerCase();/return identifier.toLowerCase();/'
run "M14 lookup lowercased only with '@' (rejected AC2 reading)" $PL "s/return identifier.trim().toLowerCase();/return identifier.includes('@') ? identifier.trim().toLowerCase() : identifier.trim();/"

# Restore check: src must equal the backup.
if diff -r "$BK" src > /dev/null; then echo "restore check: src identical to backup" >> "$OUT"
else echo "restore check: SRC DIFFERS FROM BACKUP" >> "$OUT"; fi
