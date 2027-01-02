# Evidence — t_7ae3fc03

The module-specifier scan now strips comments with a lexer that knows about
literals, and its call sites are pinned. This follows up the qa review of PR #307
(t_03dc27f5).

## What changed (tests only, no `src/` change)

- `tests/helpers/module-specifier-scan.ts` (both copies, byte-identical): the
  old regex stripper is gone. `codeOnly` is now a small lexer that copies
  string (`'…'`, `"…"`), template (`` `…${…}…` ``) and regex (`/…/flags`)
  literals verbatim. It drops only real comments. A block comment becomes a
  single space. To tell a regex from a division, the lexer looks at the
  previous token: after `)`, `]`, a name, a number, a literal, or postfix
  `++`/`--`, a `/` is a division. After a keyword (`return`, `typeof`, …), an
  operator, `{`, `}`, `(`, `,`, `;` or at the start of the file, a `/` starts a
  regex. After `.`, a keyword counts as a plain name. The file header
  documents the known limits. The remaining evasion is a regex literal placed
  right after the `)` of `if (…)`/`while (…)`. String and regex literals end at
  a line break, so a misread cannot spread past its line.
- The crypto self-test (`packages/crypto/tests/module-specifier-scan.test.ts`)
  adds the qa probes B1, B2 and B3 verbatim, plus 19 more literal and regex
  vectors. It adds 9 vectors for real comments that follow such literals and
  must still be dropped. It checks that `codeOnly` keeps literals verbatim and
  is idempotent.
- The api self-test (`apps/services/api/tests/module-specifier-scan.test.ts`)
  adds B1, B2 and B3 verbatim, plus 2 "comment after a literal" vectors.
- Call sites:
  - `apps/services/api/tests/auth/unlock-security.test.ts`: the src/ walk is
    now `scanSrcTree(dir)`. The rule `API_FORBIDDEN_MODULES` lives inside that
    function and is not a parameter. A new positive control copies `src/` to a
    temp dir and appends one real hit per forbidden module, in the B1, B2 and
    B3 shapes, plus one removed function name. It then asserts the exact
    offender list from the same function.
  - `packages/crypto/tests/server-barrel-surface.test.ts`: the local regex
    `codeOnly` is removed. It used to run before the helper, so B3 would still
    have passed even with a fixed helper. The test now uses the helper's
    `codeOnly` through `scanDir(dir)`. A positive control copies `src/` and
    appends B3 to `client-derivation.ts`, B1 to `aead.ts`, B2 to
    `kdf-params.ts` and a removed export name, then asserts the exact offender
    list.

## Mutation runs

Script: `mutants.py` (this directory), called as
`python3 mutants.py <repo-root> <absolute-output-file>`. Each mutant edits the
working tree, runs the two scan suites of the package it touches, and restores
the tree with `git checkout`. Each run ends with a dirty-path count, which is 0
in both outputs.

| Run | File | Control | Result |
| --- | --- | --- | --- |
| Branch (HEAD ba11563) | `mutants-branch-output.txt` | green (api 58/58, crypto 82/82) | 24 killed, 2 survived, 0 invalid |
| master d2bf0a4 (baseline) | `mutants-master-output.txt` | green | B1, B2, B3, H11, H12 and L0 all survive |

The mutants qa asked for (B1, B2, B3, H11, H12) survive on master and are all
killed on the branch. B1, B2 and B3 are killed by the real src/ guard test.
H11 and H12 are killed by the new positive controls. All edits are qa's,
verbatim.

Two mutants survive on the branch, both expected:

- **B4** (specifier built at run time, `'arg' + 'on2'`): the documented limit,
  which the card accepts.
- **H13** (the api scan passes `codeOnly(source)` instead of `source`): an
  equivalent mutant. `codeOnly` is idempotent, and a self-test pins that.

The other killed mutants:

- **C1–C4**: the removed-name check dropped, the walk not recursing, the crypto
  call site back on the old regex stripper, and the api rule constant
  narrowed.
- **L0–L13**: each part of the lexer disabled or inverted (string, template,
  regex, character class, escapes, regex-context rules, unterminated comment).
  The same edit goes into both helper copies, so the parity test does not mask
  the result.
- **P1**: the helper copies drift.

On master, the lexer and call-site mutants are INVALID by design: the code they
edit does not exist there.

## Round 2 (qa changes requested, comment 1934 / REPORT.txt of PR #315)

qa showed that a regex/division misread could still put the lexer out of step,
so that a later `//` or `/*` in a real string hid the import (probes P1, P1b,
P3b, P2, P4), and that ten lexer rules were not pinned (Q2, Q3, Q5, Q6, Q8, Q9,
Q10, Q14, Q16, Q17). Changes, all in the two byte-identical helper copies and
the self-tests:

1. **Merge of origin/master** (0ccf31c): the `server-barrel-surface.test.ts`
   header keeps item 6 from #312 (argon2 is a devDependency only) next to the
   t_7ae3fc03 text of item 4.
2. **Lexer fixes.**
   - TypeScript non-null postfix: a `!` on the same line as the previous token
     leaves the regex/division reading as it is, so `total! / 2` is a division
     (P1, P1b, P3b). After a line break (or a block comment that spans lines)
     the `!` starts a new statement and a regex may follow.
   - `)` of a control head: a `(` right after `if`, `while`, `for` (or
     `for await`) is tracked, and a `/` right after its `)` starts a regex. This
     closes the round-1 known limit `if (x) /\//.test(s)` (qa probe D).
   - `of` is a keyword only right after the binding of a `for (… of` head;
     anywhere else it is a name, so `const of = 4; of / 2` is a division (P2).
   - `default` added to the keywords after which a regex starts
     (`export default /[//]/` hid the rest of its line on round 1).
   - Strings: `\` + CRLF is one line continuation (P4). U+2028/U+2029 no longer
     end a string (allowed in strings since ES2019), but still end a line comment
     and a regex.
   - A hashbang line is a comment. A block comment that spans lines becomes one
     line break instead of a space, so `codeOnly` stays idempotent.
3. **Header.** The false claims ("never hides code", "a misread never spreads
   past its line") are gone. The header now says what a misread does (hides code
   up to the end of the line for `//`, up to the next `*/` for `/*`) and lists
   the only two shapes where the lexer's reading differs from the language.
   Both need code that TypeScript rejects: a `}` of an object literal or of a
   function/class expression directly followed by a division, and a prefix
   `++`/`--` directly followed by a regex literal.
4. **Vectors.** The crypto self-test has a new `OUT_OF_STEP` list (48 vectors,
   exact result `['argon2']`) and `OUT_OF_STEP_ALLOWED` (7 vectors, exact `[]`).
   It holds qa's probes P1, P1b, P3b, P2, P4 (CRLF) + the LF control, D and P5,
   one vector per keyword, and one or more vectors per qa survivor. Every vector
   is built so that the misread produces a real `//` or `/*`. The api self-test
   adds P1, P1b, P3b, P2, P4 and D verbatim under the api rule.

### Round-2 evidence

| File | What it shows |
| --- | --- |
| `mutants-branch-output.txt` | `mutants.py` on HEAD 5fac5e9: control green (api 64/64, crypto 138/138); **80 killed, 3 survived, 0 invalid**, 0 dirty paths |
| `round2-vectors-vs-round1-helper.txt` | the round-2 self-test against the round-1 helper (PR head 1641f69): 17 vectors fail there (P1, P1b, P3b, P2, P4, D, P5, …) |
| `qa-probes-rerun-round2.txt` | qa's own probe spec (`qa-probe.test.ts.txt`, branch `qa/evidence-scan-pr315`) on the round-2 helper: every `import('argon2')` probe is reported, P3 (no import) and N1–N3 (real comments) give `[]` |

`mutants.py` now also carries qa's Q1–Q19, each re-anchored on the round-2
code where that code moved (same edit, same intent), plus 15 keyword-by-keyword
Q14 mutants and N1–N22 for the round-2 rules (non-null `!`, line-break
tracking, control heads, `for … of`, binding ends, CRLF, U+2028 in strings,
hashbang). The round-1 mutants L5, L7, L11 and L13 are re-anchored too.

All ten hiding-relevant qa survivors are now KILLED: Q2, Q3, Q5, Q6, Q8, Q9,
Q10, Q14 (the line and each keyword), Q16, Q17. Every N mutant is killed.

The three survivors are expected:

- **B4** (specifier built at run time): the documented limit.
- **H13**: equivalent, because `codeOnly` is idempotent (pinned by a self-test).
- **Q1** (regex flag loop removed): equivalent, as qa found. The flag word sets
  `regexAllowed = false` either way.

Round-2 checks (after the merge of master 0ccf31c):

- `packages/crypto`: `vitest run` 255/255 (6 files).
- `apps/services/api`: `vitest run` 1462/1462 (59 files).
- `pnpm -r typecheck` rc=0, `pnpm lint` rc=0.
- `node scripts/qa/scan-test-data.mjs`: 0 findings.
- `gitleaks detect --log-opts=origin/master..HEAD --redact` and `gitleaks detect --no-git` on this directory: no leaks.

## Other checks (round 1)

- `packages/crypto`: `vitest run` gives 199/199 after the merge of master
  677e1cc, and `pnpm typecheck` is clean.
- `apps/services/api`: `vitest run` gives 1456/1456 in 59 files (run before the
  docs-only merge of master 677e1cc; the scan suites re-run after it, 58/58), and
  `pnpm typecheck` is clean.
- `node scripts/qa/scan-test-data.mjs`: 0 findings on both the branch and
  master.
- `gitleaks detect --log-opts=origin/master..HEAD --redact` finds no leaks, and
  neither does `gitleaks detect --no-git` on this directory.

AR-4: no secret, key or password appears here. All probes are module names.
