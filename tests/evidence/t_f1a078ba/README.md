# Evidence — t_f1a078ba: identifier hygiene at registration (ADR-008 C §12)

Branch `backend/t_f1a078ba-identifier-hygiene`. Card criteria as amended by the architect correction on the card
(qa condition): the lookup is unchanged. It trims and lowercases the whole identifier, with no special case for `@`.

## Changes

- `apps/services/api/src/auth/register-body.ts` trims and lowercases email and username
  (`normalizeRegisterIdentity`, the same transformation as `normalizeIdentifier` in prelogin.ts) before any rule
  runs, so the rules are checked on the exact strings that are stored. It adds `MAX_EMAIL_LENGTH = 254`
  (400 `/email`) and rejects a username containing `@` (400 `/username`, "must not contain '@'"). The size rule
  `vaultKeyEncrypted = 32` was already there and is now pinned by tests.
- `apps/services/api/src/auth/register.ts` drops its own `toLowerCase()` calls, because the validator now returns the
  normalised values. Lowercasing therefore happens in one place, and a mutant removing it is observable.
- `prelogin.ts` and `unlock-body.ts` are unchanged (AC2: the lookup is unchanged).

## Tests

| File | Type | What it pins |
| --- | --- | --- |
| `tests/auth/identifier-hygiene.unit.test.ts` | unit | trim (email, username, length after trim), lowercase, same transform as the lookup, `@` refused (incl. `a@b.test`), 254/255 boundary (and 254 + padding), vaultKeyEncrypted 31/33/48 refused and 32 accepted |
| `tests/auth/identifier-hygiene.test.ts` | integration (HTTP + SQLite) | AC1 over HTTP; AC2: `Victim@Example.test` finds `victim@example.test` (prelogin + unlock); `Bob…` is stored as `bob…`, and `BOB…`, `bob…` and padded `Bob…` give the same real prelogin parameters and all unlock; AC3: non-collision with the username `a@b.test` |
| `tests/auth/prelogin.test.ts`, `tests/auth/unlock.test.ts` | integration (adapted) | The t_b14f6627 squat pins (an email match wins over a username match) can no longer set up the squatter through registration. They now assert that registration refuses it (400), then create the squatter as a legacy row with a direct DB update. C §12 says existing dev accounts are not migrated, so email precedence stays pinned |

Local runs on this branch (agent host):

- `apps/services/api`: `npx vitest run` gives **45 files, 1097 tests passed**. `pnpm typecheck` is clean.
- root: `pnpm run test:integration:web` gives **6 files, 30 tests passed**.

## Negative controls (AC3)

`mutants.sh` applies one mutant at a time to `src`, runs the two C §12 suites, and restores `src`.
Output: `mutants-output.txt`. All 14 mutants are **KILLED**, and the restore check says "src identical to backup".

| Mutant | Rule removed | Outcome |
| --- | --- | --- |
| M1 / M2 | email not trimmed / not lowercased | killed |
| M3 / M4 | username not trimmed / not lowercased | killed |
| M5 | `@` allowed in a username | killed |
| M6 / M7 / M8 | email length rule removed / limit 255 / checked before trimming | killed |
| M9 | username length checked before trimming | killed |
| M10 / M11 | vaultKeyEncrypted size unchecked / 48 | killed |
| M12 / M13 | lookup not lowercased / not trimmed | killed |
| M14 | lookup lowercased only when the identifier contains `@` (the rejected reading of AC2) | killed |

`baseline-master.sh` runs the integration suite against master's `register-body.ts` and `register.ts`.
Output: `baseline-master-output.txt`. Result: 5 failed, 4 passed. The C §12 registration rules are absent on master.
The 4 lookup tests pass there, as expected, because the lookup is unchanged.
