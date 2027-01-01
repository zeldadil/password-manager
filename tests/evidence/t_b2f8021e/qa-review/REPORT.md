# QA review — t_b2f8021e / PR #291 (refresh token reuse detection, ADR-008 C §13, AUTH-10)

Reviewer: qa (independent review; the code was written by `backend`). Round 1, artifact lens then execution.

- PR head reviewed: `ece4afcb170999dafa46e1131ab03ba05d0077e6`.
- Base: `origin/master` = `1d5c66768202d69760190d628945ecaf4ef6183d`, which is also the merge-base, so the PR is up to date.
- Checkout: a fresh `git clone` from GitHub, `pull/291/head` merged onto `origin/master` with no conflict.
- Toolchain: Node v22.23.5 and pnpm 9.12.0, matching the CI pin.

## Verdict: pass

All five tests that ADR-008 C §13 requires are present and behavioural, and they fail when the behaviour breaks.
The implementation follows the §13 text point by point. No blocking defect was found.

## §13 requirement → evidence

| ADR-008 C §13 | Where / how verified |
| --- | --- |
| A record of every replaced token (hash only), bound to the session until it ends | Migration 0006 adds `refresh_tokens.session_id` (FK with CASCADE, plus an index). Unlock and rotation bind each new row. Spec "each rotation keeps the replaced token bound…". QA mutants Q04 (row left unbound) and Q05 (old row not revoked) are killed. |
| A replay revokes the whole session atomically: the current refresh token and every access token | `revokeSession()` runs inside the refresh transaction. The auth guard refuses soft-deleted sessions (`middleware/auth-guard.ts`, `isNull(sessions.deletedAt)`). T1 specs. Mutants M01, M08 and M10 are killed. The prod probe shows the current token → 401 and the rotated access token on `/auth/status` → 401. |
| Same mechanism as logout | `/auth/lock` now calls the same `revokeSession()` (M17 killed). |
| One `refresh_token_reuse` event carrying the session id and IP, with no token, hash or secret | T3 (level 40, sessionId, ip). M03, M04 and M05 are killed, and so are QA Q02 (wrong sessionId) and Q03 (no ip). See the **prod-entry probe** below for the real entry point. |
| The 401 is byte-identical to a never-issued token's 401 | T2 compares `rawPayload` and content-type (M02 killed). The prod probe over real HTTP returns the same body for the replay and for an unknown token. |
| Other sessions are untouched | T3 "other sessions…" plus the fullflow / web-integration AC-f tests. QA Q06 (replay revokes all sessions) is killed by 2 specs. |
| A never-issued token, or one from an already revoked session, gets a plain 401 with no event | Spec "never-issued token, token of a locked session…" and "a second replay … logs nothing more" (M06 killed). |
| A lost reply counts as a replay | The concurrent-refresh spec gives one 200, then the family is revoked. The web client is single-flight and never retries with the old token: `SessionProvider.extend()` calls `expire()` on any failure, and `ApiClient.doRefresh()` calls `failSession()`. The extension does not call `/auth/refresh`. |
| Records are purged when the session ends, is revoked or expires | T4 covers replay, lock, expiry, idle and the refresh-time sweep, plus unit specs on crafted rows. M07, M09, M11–M16 and M19 are killed. QA Q07 (the revoke also deletes the current row) and Q10 (purge moved after the lookup) are killed. |
| A mutant that skips the revocation turns a test red | M01: 9 specs fail (re-run by QA, same count). |
| ADR-004 / checklist amended | The ADR-004 and `openapi.json` descriptions were reworded. AUTH-10 is now `covered`. `validate-checklist.mjs` PASS. The tally (42 covered / 2 gap, against 41 / 3 on master) was recomputed by QA. |

## What QA ran (transcripts in this directory)

1. **Full api suite** (`run1.sh`): 57 files, **1402 passed**. `tsc --noEmit` is clean. `refresh-reuse.test.ts` passes **20/20** (verbose list in `refresh-reuse-verbose.txt`).
2. **CI check**: the `unit` job 164795345319 of run 53215890101 ran on head `ece4afc`. It executed `tests/auth/refresh-reuse.test.ts (20 tests)` and api 1402 passed (`ci-unit-job-164795345319-extract.txt`, with the sha256 of the full job log). All 13 PR checks are green, and `mergeStateStatus` is CLEAN.
3. **Implementer mutants re-run** (`run2-out.txt`, first block): control green, **22/22 killed** with the same per-mutant failure counts as `../mutants-output.txt`. M00 (master's `refresh.ts`) fails 15 specs. The tree was restored to its pre-run state.
4. **10 extra QA mutants** (`qa-mutants.sh`, second block of `run2-out.txt`). These target sites that the implementer's list did not touch. Each survivor on the 5 focused suites is re-graded on the full api suite. Result: **9 killed**, with the killing test named on each line.
   - **Q09 survived**: it swaps `behavior: 'immediate'` for `'deferred'`, and it stays green on both the focused suites and the full suite.
   - This confirms the implementer's equivalence claim. `src/db.ts` opens a single better-sqlite3 connection, and the transaction body is synchronous, so the two modes cannot differ inside one API process.
   - This is a bounded caveat, not a defect. The `immediate` mode only starts to matter if a second writer process ever shares the DB file.
5. **Prod-entry probe**: `qa-probe-prod-entry.tail.ts` was appended to the first 256 lines of `tests/production-logging.test.ts`, so it reuses `bootProduction()`. It starts the real `tsx src/index.ts` with `NODE_ENV=production` and no logger option, then runs register → unlock → refresh → replay → unknown token → current token → `/auth/status` over real HTTP. Result line in `run2-out.txt`:
   - replay 401 `Invalid refresh token`, byte-equal to the unknown-token body;
   - current token after the replay → 401, and the rotated access token → 401;
   - **exactly one** stdout JSON line: `securityEvent: refresh_token_reuse`, level 40, with a uuid sessionId and ip `127.0.0.1`. Its keys are `hostname, ip, level, msg, pid, reqId, securityEvent, sessionId, time`;
   - stderr is empty, and the leak scan (tokens, both hashes, every register field) found nothing.

   The probe file was removed afterwards, and `git status` is clean.
6. **Docs/DB** (`docs-out.txt`): `validate-checklist.mjs` PASS, and `drizzle-kit generate` reports "No schema changes".

## Non-blocking observations

- **PR body is stale on one point.** It still says `ops-pre-migration.test.ts::previousVersion` "builds the previous schema generically, because SQLite cannot DROP COLUMN". The code undoes 0006 in place with `DROP COLUMN`. The implementer corrected this in PR comment 8293502026 and on the card. The merger may want to fix the body before the squash message is written.
- **`refresh_tokens.session_id` is nullable**, because of the migration backfill. Today only `unlock.ts` and `refresh.ts` insert rows, and both bind the session (Q04 and M18 are killed). A future insert path that forgets `sessionId` would silently turn off replay detection for that token without any test going red. Recommendation only, with no card created: a `NOT NULL` constraint once pre-0006 rows have aged out, or a spec that lists every insert site.
- **Known limits are documented in the README, and QA accepts them as stated.** Tokens replaced before 0006 stay unbound, a one-time window. The purge sweep is global and runs on every unlock/refresh.
- **The idle-session purge removes the replay signal for that session.** Once a session has been idle past the auto-lock timeout, its replaced records are swept, so a later replay gets the plain 401 with no event. The session itself can no longer refresh, because the idle check rejects it, so there is no security gap. This follows §13 ("records deleted when the session ends").
