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

## Other checks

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
