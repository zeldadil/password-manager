#!/usr/bin/env bash
# QA extra mutants for t_f1a078ba / PR #204: nearest-alternative and cross-file
# mutants the implementer's mutants.sh does not cover. One mutant at a time,
# restore from backup, assert src identical at the end.
set -u
ROOT="$(cd "$(dirname "$0")" && pwd)/r1"
OUT="$(cd "$(dirname "$0")" && pwd)/out/05-qa-mutants.txt"
API="$ROOT/apps/services/api"
cd "$API" || exit 2
BK="$(cd "$(dirname "$0")" && pwd)/src-backup"
rm -rf "$BK" 2>/dev/null; cp -r src "$BK"
SUITES="tests/auth/identifier-hygiene.unit.test.ts tests/auth/identifier-hygiene.test.ts tests/auth/prelogin.test.ts tests/auth/prelogin-unit.test.ts tests/auth/unlock.test.ts tests/auth/unlock-body.unit.test.ts tests/auth/register.test.ts tests/auth/register-body.unit.test.ts tests/auth/unlock-security.test.ts"

run() {
  local name="$1" file="$2" expr="$3"
  cp "$BK/${file#src/}" "$file"
  sed -i "$expr" "$file"
  if cmp -s "$BK/${file#src/}" "$file"; then
    echo "$name | NOT APPLIED" >> "$OUT"; return
  fi
  local log; log="$(npx vitest run $SUITES 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g')"
  local summary; summary="$(printf '%s\n' "$log" | grep -E '^ +Tests ' | head -1 | sed 's/^ *//')"
  local to; to="$(printf '%s\n' "$log" | grep -c 'timed out')"
  local files; files="$(printf '%s\n' "$log" | grep -E '^ FAIL ' | sed -E 's/^ FAIL +//; s/ >.*//' | sort -u | tr '\n' ' ')"
  if printf '%s\n' "$log" | grep -qE 'Tests .*failed'; then
    echo "$name | KILLED | $summary | timeouts=$to | failing files: $files" >> "$OUT"
  else
    echo "$name | SURVIVED | $summary | timeouts=$to" >> "$OUT"
  fi
  cp "$BK/${file#src/}" "$file"
}

RB=src/auth/register-body.ts
RG=src/auth/register.ts
PL=src/auth/prelogin.ts
UB=src/auth/unlock-body.ts
: > "$OUT"
echo "suites: $SUITES" >> "$OUT"
run "Q1 unlock lookup not lowercased (unlock-body only)"   $UB 's/const identifier = normalizeIdentifier(raw.identifier);/const identifier = raw.identifier.trim();/'
run "Q2 unlock lookup not normalised at all"               $UB 's/const identifier = normalizeIdentifier(raw.identifier);/const identifier = raw.identifier;/'
run "Q3 email-over-username precedence dropped (squat pins)" $PL 's/return rows.find((row) => row.email === identifier) ?? rows\[0\];/return rows[0];/'
run "Q4 register adds NFKC (diverges from lookup)"         $RB 's/return value.trim().toLowerCase();/return value.trim().toLowerCase().normalize("NFKC");/'
run "Q5 register Turkish-locale lowercase"                 $RB "s/return value.trim().toLowerCase();/return value.trim().toLocaleLowerCase('tr-TR');/"
run "Q6 '@' refused only when not leading"                 $RB "s/if (username.includes('@'))/if (username.indexOf('@') > 0)/"
run "Q7 email length >= 254"                               $RB 's/if (email.length > MAX_EMAIL_LENGTH)/if (email.length >= MAX_EMAIL_LENGTH)/'
run "Q8 register.ts stores the raw (untrimmed) email"      $RG 's/const { email, username } = input;/const email = (request.body as RegisterBody).email; const { username } = input;/'
run "Q9 register.ts stores the raw (untrimmed) username"   $RG 's/const { email, username } = input;/const username = (request.body as RegisterBody).username; const { email } = input;/'
run "Q10 trim only ASCII spaces"                           $RB "s/return value.trim().toLowerCase();/return value.replace(\/^ +| +\$\/g, '').toLowerCase();/"
run "Q11 username trimmed only at the end"                 $RB 's/const username = normalizeRegisterIdentity(raw.username);/const username = raw.username.trimEnd().toLowerCase();/'

if diff -r "$BK" src > /dev/null; then echo "restore check: src identical to backup" >> "$OUT"
else echo "restore check: SRC DIFFERS FROM BACKUP" >> "$OUT"; fi
git -C "$ROOT" status --porcelain -- apps/services/api/src >> "$OUT"
echo "git status (src) above; empty = clean" >> "$OUT"
