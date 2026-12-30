# t_b14f6627 — prelogin/unlock test gaps (QA conditions on t_9a736039, PR #179)

Tests only: `src/` is unchanged. The code already behaved correctly; these tests
pin the behaviour so that the QA reviewer mutants Q9, Q10 and Q14 now fail.

## New tests (20; the 4 suites go from 105 to 125)

| # | Card item | File | Test |
|---|-----------|------|------|
| 1 | Email beats username (prelogin) | `apps/services/api/tests/auth/prelogin.test.ts` | `t_b14f6627: an email match wins over a username match`: the attacker registers `username = <victim email>`, in both orders (attacker first, victim first). `prelogin(victim email)` (as sent, and also upper-cased and padded) returns the victim's salt and verifierSecret, never the attacker's. The other identifiers (attacker email, victim username) still resolve to their own owner. |
| 1 | Email beats username (unlock, BE-OPB-5) | `apps/services/api/tests/auth/unlock.test.ts` | `t_b14f6627: unlock resolves an email to its owner…`, both orders: (a) `unlock(victim email, victim proof)` returns 200 with the victim's wrapped vault key; (b) `unlock(victim email, attacker proof)` returns 401 `Invalid credentials`. `failed_attempts` moves to 1 on the victim and stays 0 on the attacker, and both accounts still unlock through their own email. |
| 1 | Email beats username (unit) | `apps/services/api/tests/auth/prelogin-unit.test.ts` | `pickIdentifiedUser`: the email owner wins for both row orders `[victim, squatter]` and `[squatter, victim]`; a single username match is returned; no match gives `undefined`. |
| 2 | 320-character boundary | `prelogin.test.ts` | 320 chars → 200 with the fake parameters of that identifier (independent HMAC recomputation). 320 chars plus surrounding whitespace → 200, because the length is checked after trim. 321 chars → ADR-004 400 on `identifier`, with no parameters. Lengths are literals, not `MAX_IDENTIFIER_LENGTH ± 1`. |
| 2 | 320-character boundary | `prelogin-unit.test.ts`, `unlock-body.unit.test.ts` | `MAX_IDENTIFIER_LENGTH === 320`. `validateUnlockBody`: 320 chars accepted; 321 chars refused on `/identifier`. |
| 3 | No extra normalisation | `prelogin.test.ts` | Unknown identifiers `"  ﬁLe.Lig@Example.TEST "` (U+FB01) and `"Jose\u0301.Comb@example.test"` (e + U+0301): the fake values equal the independent recomputation over `trim().toLowerCase()` only. The NFC/NFKC-folded form gets different values. |
| 3 | No extra normalisation (unit) | `prelogin-unit.test.ts` | `normalizeIdentifier` keeps U+FB01 and keeps the combining sequence decomposed. The result is never the NFKC form (both vectors) and never the NFC form (combining vector). |

Synthetic data only: `.test` domains and random register bodies (`syntheticRegisterBody` / `syntheticAccount`).

## Mutation check — `mutants.sh`

`bash tests/evidence/t_b14f6627/mutants.sh <absolute output>` runs each mutant
against the 4 suites (prelogin, prelogin-unit, unlock, unlock-body.unit). Before
each run it backs `src` up to a unique `$TMPDIR` directory, and it restores `src`
afterwards; it ends with a `diff -r` guard that prints `src restored: identical
to backup`.

| Mutant | Change | Master tests (`mutants-master-baseline.txt`) | This branch (`mutants-branch.txt`) |
|--------|--------|------|------|
| Q9 (QA) | `pickIdentifiedUser` → `rows[rows.length - 1]` | SURVIVED 105/105 | **KILLED** 7 failed |
| Q9b | `pickIdentifiedUser` → `rows[0]` (email precedence dropped) | SURVIVED | **KILLED** 1 failed (unit) |
| Q9-prelogin | prelogin `findUser` skips `pickIdentifiedUser`, returns the last row | SURVIVED | **KILLED** 2 failed |
| Q9-unlock | `verify-proof.ts` skips `pickIdentifiedUser`, returns the last row | SURVIVED | **KILLED** 4 failed |
| Q14 (QA) | `MAX_IDENTIFIER_LENGTH = 254` | SURVIVED | **KILLED** 4 failed |
| Q14b | `MAX_IDENTIFIER_LENGTH = 321` | SURVIVED | **KILLED** 3 failed |
| Q10 (QA) | `normalizeIdentifier` adds `.normalize('NFKC')` | SURVIVED | **KILLED** 5 failed |
| Q10b | `normalizeIdentifier` adds `.normalize('NFC')` | SURVIVED | **KILLED** 3 failed |

Both runs are from 2026-12-30. The baseline ran in a separate `git worktree` of
origin/master `415bf2a` with the same script, so the "SURVIVED" column shows
that master's suites did not catch these mutants. The branch run's header names
the local test commit (`39c1e8f`), before the evidence commit was amended in;
its `src/` is identical to `415bf2a`.

### Note on Q9b (integration-equivalent)
With the `email = ? OR username = ?` query, the current SQLite plan returns the
email-index row first in both registration orders. A "first row" mutant is
therefore not observable end to end, which matches QA's finding on t_ee73a91a.
The unit test on `pickIdentifiedUser` kills it whatever the row order. Q9
("last row") is killed end to end in both orders, for both prelogin and unlock.

## Other runs (local, Node 22, pnpm 9.12 frozen lockfile)
- `apps/services/api`: `pnpm typecheck` passes; `npx vitest run` → 42 files, 1056/1056 passed.
- `node scripts/qa/scan-test-data.mjs` → 14 findings, the same as the master
  baseline. None is in a file this branch touches.

## Out of scope here
The architect comment on this card (TRUST_PROXY) was superseded by the
2026-12-30 decision on t_801ef085 (ADR-008 C §11, PR #197). Its implementation
is tracked on t_61eb3e4a.
