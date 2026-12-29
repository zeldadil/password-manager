# Evidence — t_7d75c413 (BE-RES-2)

POST /api/v1/resources requires a client-generated UUID v4 id (ADR-010 §5).
The card comment from architect adds §9 (strict secret sizes on POST and PATCH)
and §10 (unique IV per vault, 409 and a security event).

All runs below were made on branch `backend/t_7d75c413-resource-client-id`,
on a fresh clone of `origin/master` at `1bcd25f`, on the agent host.

## Files in this directory

| File | Content |
|---|---|
| `01-new-suites-verbose.txt` | Verbose run of the 3 new suites: 105 tests, all passing |
| `02-api-full-suite.txt` | Full api suite: 1036/1036 (42 files); master baseline 929/929 (39 files) |
| `03-web-integration.txt` | `pnpm run test:integration:web`: 24/24 (4 files) |
| `04-web-unit.txt` | `apps/web` vitest: 529/529 (43 files) |
| `mutants.sh` | Mutation script (backup, sed, run, restore) |
| `mutants-output.txt` | Its output: 15/15 mutants killed, `src` restored identical |

## Acceptance criteria

| AC | Where it is proven |
|---|---|
| AC1 — id required, canonical lowercase v4; missing/malformed → 400 naming `/id` | `resources-client-id.test.ts` "missing id", "null id", 7 malformed cases; `resource-body.unit.test.ts` (24 id cases) |
| AC1 — existing id → 409, also when another user owns it, no leak | "duplicate id in the caller own vault", "duplicate id held by ANOTHER user" (same envelope as the own case, no foreign value in the payload, foreign row untouched), "SOFT-DELETED resource", "concurrent creates" (1 × 201, 7 × 409) |
| AC1 — the server never replaces the id | "valid id → 201 with the SAME id; the DB row carries it" (mutant M1 kills it) |
| AC2 — ADR-004 updated in the same PR; existing API tests send an id | `architecture/adr/ADR-004-api-contract.yaml` + regenerated `openapi.json`; `resources.test.ts`, `security-be003.test.ts`, `tags.test.ts` go through `tests/helpers/resource-fixtures.ts` |
| AC3 — valid → 201 same id, absent → 400, non-v4 → 400, duplicate → 409; suites green | same file; `02-api-full-suite.txt`, `03-web-integration.txt` |
| §9 — sizes after strict decode, on POST and PATCH | "secret field sizes" block: 9 cases × POST + 9 cases × PATCH, plus the boundary cases |
| §10 — IV unique per vault → 409 + security event, no secret in logs | "secretIv unique within a vault" block; `migration-be-res2.test.ts`; the AR-2 log scan reads the whole capture since `createServer()` |

## Decisions to review

1. The PATCH IV check includes the resource's own current IV: re-sending it is a 409, because ADR-010 §2 says every re-encryption uses a fresh IV.
2. The id check runs before the IV check, so a client retrying the same create gets the plain `/id` 409 and does not raise an IV-reuse alarm (mutant M10).
3. Both 409s name their field (`/id` or `/secretIv`) through a new optional `field` argument of `httpError`. The message stays the generic per-status text.
4. The index covers soft-deleted rows: a deleted resource's IV was still used under the vault key.
5. Migration 0005 fails on a dev database that already reuses an IV inside one vault. It rolls back atomically, and ADR-010 says to reset such databases. A test pins this.

## Scans

- `node scripts/qa/scan-test-data.mjs`: 14 findings on the branch and 14 on master; the per-file FAIL lists are identical.
- `gitleaks detect --log-opts="origin/master..HEAD" --redact`: no leaks found.
- `pnpm typecheck`: clean in `apps/services/api` and `apps/web`.

## Not run here

- Playwright e2e (WebKit cannot launch on this host). CI's `e2e` job is the evidence for it.
- Mutant M15 (ciphertext minimum 1 → 0) is only killed by the test that pins the constant. Its behavior is equivalent: strict decoding already rejects `""`, the only input that decodes to 0 bytes.
