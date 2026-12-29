# Evidence — t_daefb0ed (BE-RES-1, ADR-010 §1–§4, §6–§8)

Commands run on branch `backend/t_daefb0ed-resource-secret`, based on master `1bcd25f` (ADR-010 merged via PR #187).

## Files

- `mutants.sh` — mutation script: back up `packages/crypto/src/resource-secret.ts`, apply one sed edit, run
  `tests/resource-secret.test.ts`, restore. It ends by checking that the source matches the backup.
- `mutants.out` — the output of `bash tests/evidence/t_daefb0ed/mutants.sh`: 14 mutants, 14 killed, 0 survived,
  source restored. Each kill lists the tests that caught it, so every kill comes from behaviour, not from a compile error.

## Mutants required by the card (AC4)

| Mutant | Killed by |
|---|---|
| M1 AAD removed on both sides | independent node:crypto open with/without AAD; copy to another id |
| M2 AAD removed on encrypt only | round trip |
| M3 fixed IV | two encryptions differ; `getRandomValues` called per call; 100 distinct IVs |
| M13 IV drawn once, reused | same three tests |
| M14 TextDecoder `fatal: false` (QA r1) | valid JSON whose password holds byte 0xff → `decryption failed` |

The other mutants (lowercasing, AAD prefix, HKDF-key refusal, zeroing on encrypt/decrypt, `v = 1` check, unknown keys,
generic error, strict base64) are listed in `mutants.out`.

## Test runs (local, this branch)

- `packages/crypto`: `pnpm typecheck` clean; `npx vitest run` — 5 files, 141 tests passed
  (31 in `tests/resource-secret.test.ts`).
- `apps/services/api`: `pnpm typecheck` clean; `npx vitest run` — 39 files, 929 tests passed.
- `apps/web`: `pnpm typecheck` clean; `npx vitest run` — 43 files, 529 tests passed.
- `node scripts/qa/scan-test-data.mjs`: 14 findings, the same as the master baseline. None are in the new files.
