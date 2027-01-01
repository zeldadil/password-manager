#!/bin/bash
# t_615c6c79 — non-vacuity of scripts/qa/validate-checklist.mjs (checks 3, 4, 6, 7).
# Each control is a mutated copy of the checklist written to a scratch dir (never to the repo);
# the validator runs on it with --root <repo> and must exit 1 naming the expected check.
# The positive run (unmodified file) must exit 0. Run from the repository root.
set -u
REPO="$(git rev-parse --show-toplevel)"
V="$REPO/scripts/qa/validate-checklist.mjs"
DOC="$REPO/tests/security/NEGATIVE_TEST_CHECKLIST.md"
S="$(mktemp -d "${TMPDIR:-/tmp}/t615-controls.XXXXXX")"
pass=0; bad=0

run() { # name, file, expected exit, expected substring
  out="$(node "$V" "$2" --root "$REPO" 2>&1)"; rc=$?
  if [ "$rc" = "$3" ] && printf '%s\n' "$out" > "$S/out.txt" && grep -qF -- "$4" "$S/out.txt"; then
    echo "OK   $1 — exit $rc, found: $4"; pass=$((pass+1))
  else
    echo "BAD  $1 — exit $rc (want $3), want substring: $4"; printf '%s\n' "$out" | tail -5; bad=$((bad+1))
  fi
}
mut() { # name, node replacement program body operating on `t`
  node --input-type=module -e "import {readFileSync,writeFileSync} from 'node:fs'; let t=readFileSync(process.argv[1],'utf8'); const o=t; $2; if(t===o){console.error('mutation did not apply: $1');process.exit(3)} writeFileSync(process.argv[2],t)" "$DOC" "$S/$1.md"
}

run "P0 unmodified checklist" "$DOC" 0 "PASS — "
( cd / && node "$V" "$DOC" > "$S/p1.txt" 2>&1 ); rc=$?
if [ "$rc" = 0 ]; then echo "OK   P1 run from / (root found via git) — exit 0"; pass=$((pass+1)); else echo "BAD  P1 run from / — exit $rc"; bad=$((bad+1)); fi

git -C "$REPO" show 19cf036:tests/security/NEGATIVE_TEST_CHECKLIST.md > "$S/N1.md"
run "N1 revision 1 (master 19cf036)" "$S/N1.md" 1 "status problems"

mut N2 "t=t.replace('\`apps/services/api/tests/auth/unlock.test.ts\`','\`apps/services/api/tests/auth/unlock-missing.test.ts\`')"
run "N2 covered row cites a missing file" "$S/N2.md" 1 "CRY-08: \"apps/services/api/tests/auth/unlock-missing.test.ts\" does not exist"

mut N3 "t=t.replace('\`packages/crypto/tests/crypto.test.ts\`','\`packages/crypto/src/**/__tests__/aead.test.ts\`')"
run "N3 covered row cites a glob" "$S/N3.md" 1 "CRY-01: glob"

mut N4 "t=t.replace('answers \`409\` on an existing account: t_527182b2','answers \`409\` on an existing account')"
run "N4 partial without a card" "$S/N4.md" 1 "AUTH-02: \"partial\" without a tracking card"

mut N5 "t=t.replace('N/A — replaced by ADR-008 A §3.1/§3.2 (and §5 leak statement); no \`GET /users/{id}\` route','N/A — removed')"
run "N5 N/A without a reference" "$S/N5.md" 1 "LEAK-05: \"N/A\" without the ADR"

mut N6 "const l=t.split('\n').find(x=>x.startsWith('| CRY-01 |')); t=t.replace(l, l+'\n'+l)"
run "N6 duplicate row" "$S/N6.md" 1 "CRY-01: 2 table rows"

mut N7 "t=t.replace(/(\| WEB-05 \|.*\| )covered \|/, '\$1done |')"
run "N7 unknown status" "$S/N7.md" 1 "WEB-05: status \"done\""

mut N8 "t=t.replace('| AUTH-04 | MFA failure — wrong / expired / reused TOTP code | Not applicable in V1: no MFA on the account | — | V2 · V5 | N/A','| AUTH-04 | MFA failure — wrong / expired / reused TOTP code | Not applicable in V1: no MFA on the account | — | V2 · V5 | covered. was N/A')"
run "N8 non-N/A row without a path" "$S/N8.md" 1 "cases missing a test path — AUTH-04"

blob="$(openssl rand -base64 33)"   # 44 chars, generated at run time, never written to the repo
node --input-type=module -e "import {readFileSync,writeFileSync} from 'node:fs'; writeFileSync(process.argv[2], readFileSync(process.argv[1],'utf8') + '\nKey sample: \`' + process.argv[3] + '\`\n')" "$DOC" "$S/N9.md" "$blob"
run "N9 base64 blob still caught (path mask positive control)" "$S/N9.md" 1 "long base64 blob"

mut N10 "t=t.replace(/(\| LEAK-05 \|[^\n]*)\| N\/A/, '\$1| extra | N/A')"
run "N10 seven cells" "$S/N10.md" 1 "LEAK-05: 7 cells"

echo
echo "controls: $pass ok, $bad bad"
[ "$bad" = 0 ]
