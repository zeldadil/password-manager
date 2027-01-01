# Evidence — t_b2f8021e: refresh token reuse detection (ADR-008 C §13, checklist AUTH-10)

Security review finding t_72879f5b (Moyenne): replaying a rotated refresh token got a 401 but left the session
alive (QA probe P2: unlock → refresh(R1)=200 → refresh(R1)=401 → refresh(R2)=**200**). The architect's decision
(comment on the card, specified in ADR-008 C §13 by t_80e31cae): a replay revokes the whole token family of that
unlock, logs a security event without secrets, and returns the same 401 as a never-issued token.

## What changed

| File | Change |
| --- | --- |
| `apps/services/api/src/schema.ts` + `migrations/0006_refresh_token_session.sql` | `refresh_tokens.session_id` (FK → `sessions.id`, ON DELETE CASCADE, indexed). The migration binds the current token of each existing session (backfill), so the first rotation after the upgrade already records a replaceable token. |
| `apps/services/api/src/auth/session-revoke.ts` (new) | `revokeSession()` — revoke the current refresh token, delete the session's replaced-token records, soft-delete the session. `purgeEndedSessionRecords()` — delete the replaced-token records of deleted, expired, or auto-lock-idle sessions (the current-token row is kept, so the existing 401 messages do not change). |
| `apps/services/api/src/auth/refresh.ts` | The whole check + rotation runs in ONE synchronous IMMEDIATE transaction. No live session holds the hash, but a row bound to a live session does: it is a **replay** → `revokeSession()`, warn event `securityEvent: refresh_token_reuse` with `sessionId` + `ip` only, and the same `{"error":"Unauthorized","message":"Invalid refresh token"}` 401. |
| `apps/services/api/src/auth/lock.ts` | `/auth/lock` ends the session through the same `revokeSession()` (one transaction), which also purges its records. |
| `apps/services/api/src/auth/unlock.ts` | The refresh-token row is bound to its session; each unlock sweeps ended sessions' records. |
| `architecture/adr/ADR-004-api-contract.yaml` + `openapi.json` | The `/auth/refresh` description refers to ADR-008 C §13 (regenerated with `pnpm build:openapi`). |
| `tests/security/NEGATIVE_TEST_CHECKLIST.md` | AUTH-10 `gap` → `covered`, with the new test file. `validate-checklist.mjs`: PASS. |

Behaviour that changed for existing tests (the old behaviour was the AUTH-10 gap itself): `security.test.ts`
("newly rotated refresh token works") and the two AC-f tests in `fullflow.integration.test.ts` and
`tests/integration/web/token-refresh.integration.test.ts` asserted that the current token still worked after a
replay. They now assert that it is refused, and that the other session still works.
`tests/ops-pre-migration.test.ts::previousVersion` and `deploy/smoke/backup-restore-drill.sh::simulate_previous_version`
undo the newest migration in place to simulate a pending migration. They used to drop 0005's index, so migration 0006
then failed on a duplicate column (CI `docker-images` red on the first push). They now undo 0006 instead: drop
`idx_refresh_tokens_session_id`, then `ALTER TABLE refresh_tokens DROP COLUMN session_id` (SQLite accepts it for a
column-level REFERENCES, checked with better-sqlite3), and the data stays.

## ADR-008 C §13 test list → spec (`apps/services/api/tests/auth/refresh-reuse.test.ts`, 20 tests)

| §13 test | Spec(s) |
| --- | --- |
| a replay revokes the session and its access token | `T1: a replay revokes the session…` (current refresh token, both access tokens on `/auth/status` and `/api/v1/resources` → 401, `deleted_at` set); `T1: the QA probe P2 sequence`; `T1: replaying any older token of the chain` |
| the replay's 401 body is byte-identical to the body for an unknown token | `T2:` compares `rawPayload` bytes and content-type; the body is not the "revoked or expired" one |
| the event is logged without secrets, and other sessions keep working | `T3: one warn event…` (level 40, session id, client IP; the whole log capture since `createServer()` contains no token, no token hash, no authProof); `T3: other sessions of the same user keep working` |
| records are purged at session end | `T4:` on replay, on lock, on expiry and on idle (swept by the next unlock), swept by a refresh, and unit specs on crafted rows (the boundary just under the auto-lock timeout stays live) |
| a mutant that skips the revocation turns a test red | M01 below: KILLED (9 specs red) |
| never-issued token / already revoked session → plain 401, no event | `never-issued token, token of a locked session…`; `a second replay after the revocation logs nothing more` |
| "a lost reply counts as a replay" | `two concurrent refreshes with the same token: one 200, one 401, and the family is revoked` |

Transcript: `refresh-reuse-verbose.txt`.

## Mutation run

The mutants script in this directory (run from `apps/services/api`: `bash <script> <absolute output path>`) makes
one perl edit per mutant to `src/` or the migration. It checks that the edit applied, runs the five refresh/lock
suites (88 tests), and restores the tree. The last line checks that `src/` and `migrations/` are identical to the
copy taken before the run. Output: `mutants-output.txt`. Result: control green, **22/22 killed**. M00 is the
pre-fix `refresh.ts` from `origin/master` (15 specs red).

One mutant was left out as equivalent: removing `{ behavior: 'immediate' }`. The API has a single better-sqlite3
connection, and the transaction body is synchronous, so a DEFERRED transaction is serialized just the same. The
concurrent-refresh spec covers the property that matters (one winner, then the family is revoked). M00 shows that
the old async read-then-write path fails that spec.

## Checks run on the branch (agent host)

- `pnpm typecheck` (api): clean. `npx drizzle-kit generate`: "No schema changes".
- api `npx vitest run`: **57 files, 1402 tests passed**.
- `pnpm test:integration:web`: **10 files, 47 tests passed**.
- `node scripts/qa/scan-test-data.mjs`: PASS, 0 findings.
- `node scripts/qa/validate-checklist.mjs`: PASS.
- `npx -y markdownlint-cli2@0.14.0` on the checklist and this file: 0 errors.
- `gitleaks detect --log-opts=origin/master..HEAD --redact`: see the PR body.

## Known limits (documented, not hidden)

- Tokens replaced **before** migration 0006 cannot be bound to a session (the old schema did not record the link),
  so replaying one of them gets the plain 401 without revocation. This is a one-time window that closes at the
  first rotation after the upgrade, because the backfill binds every session's current token.
- The sweep runs at every unlock and every refresh, over the `sessions` table (indexed delete on
  `refresh_tokens.session_id`). That is fine at self-hosted scale. If `sessions` grows large, move the sweep to a
  periodic job.
- Records of an abandoned session that never comes back are deleted by the next unlock or refresh of **any** user
  after the session ends (the sweep is global). Growth is bounded by the rotations made while the session was live.
