# Evidence — t_5ab15091: change-password, bound on local wrong-password failures + unknown outcome

Decision: t_09a57d85 (architect, option B), ADR-008 C §10 (PR #190). QA conditions on PR #190 are also
covered (operator note on the card): (1) the counter is scoped to the session, not to the page; (2) after the
request is sent, anything other than a well-formed 2xx or a definitive 400/401/423/429 is an unknown outcome
(5xx included).

Every file listed here is real output, captured on the tree of the PR commit. The tree was first built on
`f2dab0e` (PR #189 head) as commit `704009b`. It was then cherry-picked onto `origin/master` `f39e806` (the
#189 squash) without change: `git diff f2dab0e f39e806` and `git diff 704009b HEAD` are both empty. Run
with Node v22.23.4 and pnpm 9.12.0.

## What changed

| File | Change |
|---|---|
| `apps/web/src/auth/pmV1.ts` | A local rewrap (AES-GCM tag) failure becomes `wrong-current-password`; nothing is sent. After `POST /auth/change-password` has been sent, only a well-formed 2xx or a definitive `400/401/423/429` is a known outcome. Everything else becomes `outcome-unknown`: fetch rejected, a 2xx that is not JSON or lacks fields, any 5xx, any other status. Before the request, `network`/`protocol` are unchanged. |
| `apps/web/src/auth/SessionProvider.tsx` | `recordChangePasswordFailure()` / `resetChangePasswordFailures()`. The count is a `useRef` of the provider: memory only, never rendered or stored, and it outlives the page component. A new unlock (`login` with a vault key) resets it, and so does `clear()`. A token refresh (`login` without a vault key) does not. New nav-state type `ChangePasswordLockedState`. |
| `apps/web/src/pages/ChangePasswordPage.tsx` | `MAX_LOCAL_CURRENT_PASSWORD_FAILURES = 3`. On the 3rd consecutive local failure the page calls `useLock()`: `POST /auth/lock` with the bearer token, then `/unlock` with a notice, then the session is cleared. On `outcome-unknown` it calls `useLock()` with the unknown-outcome state and never shows "could not be changed". A success resets the count. Server 401s are not counted locally, because the server already counts them. |
| `apps/web/src/auth/useLock.ts` | Takes an optional navigation state for `/unlock`. |
| `apps/web/src/auth/MasterPasswordForm.tsx` | Unlock-screen notices (`role=status`). The unknown-outcome guidance stays visible after a refused unlock, because that is when "use the old one" applies. |

UI text: the app UI is in English, so the card's French message is rendered as **"Unknown outcome: unlock with
your new master password; if it is refused, use the old one."** A test pins this exact string. After 3 failures the notice reads: "Too many incorrect current master passwords. The vault was locked: unlock again to continue."

## Acceptance criteria → proof

| AC | Proof |
|---|---|
| AC1: 3 local failures lock the session (useLock), and an unlock is needed | `ChangePasswordPage.bound.test.tsx`: "3 consecutive local failures lock the session (useLock) and send NO change request". The auth traffic is exactly `prelogin ×3, /auth/lock`, the lock carries `Bearer access-1`, the session is emptied, and the page lands on `/unlock` with the notice. Integration (`09-…`), real crypto + real API, AC1: the same trace with `POST /auth/lock 200`, and the server then refuses the old refresh token (401). The re-unlock is `POST /auth/unlock 200` (server-counted). |
| AC1: memory only, reset after a success or a new unlock | Tests: "a new unlock resets the count", "2 failures then a success reset the count", "a token refresh does NOT reset the count". `setItem` is never called. In the integration AC1 test, one wrong guess after the re-unlock does not lock. |
| QA cond. 1: session scope | "the count is session-scoped: 2 failures, leave the page, come back, 1 failure → locked, no change request". Mutant N2 moves the counter into the page (`useRef`) and is killed. |
| AC2: ambiguous outcome → message + lock, never "not changed" | Page tests cover each case: reply lost, malformed 2xx (missing fields), malformed 2xx (not JSON), 504, 502, 503, 500, 404. Each lands on `/unlock` with the guidance, `/auth/lock` is sent, and none of "could not be changed", the network message or "Master password changed" appears. Integration: the server commits, then the reply is lost or replaced by a proxy 504. The trace is `prelogin 200, change-password 200, lock 401`, and unlocking with the NEW password works. Unit (real crypto): a lost reply after a commit gives `outcome-unknown`, and the new password unlocks. |
| QA cond. 2: definitive vs. unknown | Definitive 400/401/423/429 keep the page, show the fixed message and do not lock (4 tests). A 504 gives the unknown outcome (unit + page + integration). Mutants N8 (all non-2xx definitive) and N9 (423 dropped) are killed. |
| AC3: tests + negative control | See below. N1 is the requested negative control (counter removed). |

## Results

| File | Command | Result |
|---|---|---|
| `01-web-new-and-touched-verbose.txt` | `vitest run` on the bound spec + page spec + `changePassword.test.ts` (verbose) | 3 files, **46 passed** (bound 23, page 11, unit 12) |
| `02-web-pnpm-test.txt` | `apps/web: pnpm test` | 46 files, **578 passed** |
| `03-root-test-unit.txt` | root `pnpm test:unit` | crypto 119, web 535, api 929, all passed |
| `04-typecheck.txt` | `apps/web: pnpm typecheck` | rc 0 |
| `05-web-lint.txt` | `apps/web: pnpm lint` | 0 errors. 6 warnings, the same count as on master. The 2 in `SessionProvider.tsx` (exhaustive-deps on `endSession`, react-refresh) are also there on master `f39e806`; checked by linting master's copy of the file. Prettier clean. |
| `06-web-a11y.txt` | `apps/web: pnpm test:a11y` | **23 passed** |
| `07-web-build.txt` | `apps/web: pnpm build` | rc 0 |
| `08-root-test-integration.txt` | root `pnpm test:integration` | web app 43, api 929, web full-stack **30 passed** (27 before + 3 new) |
| `09-integration-bound-verbose.txt` | new full-stack spec (verbose, React `act` warnings filtered out) | **3 passed** |
| `10-scan-test-data.txt` | root `pnpm scan:test-data` | rc 1. 14 findings, **all in files this PR does not touch**, already present on master: `security.test.ts`, `be001h…`/`openapi.test.ts` (`doc.info`), `migration.test.ts` (`fk.to`), `PasswordGeneratorPanel.test.tsx`, `vault.test.ts`, `smoke.spec.ts`. Zero findings in the new or changed files. |
| `11-gitleaks.txt` | `gitleaks detect --log-opts="origin/master..HEAD" -v` (the single PR commit on top of `f39e806`) | 1 commit scanned, no leaks found |
| `mutation-run.txt`, `mutation-results.json` | `node mutate.mjs <repo> mutation-results.json` | **15/15 killed** |

Axe: the lock notice and the unknown-outcome guidance (including after a refused unlock) show 0 violations
(page spec).

## Mutation probes (`mutate.mjs`)

Each probe applies a mutation, runs the named spec, and restores the file byte for byte.

| Id | Mutation | Result |
|---|---|---|
| **N1 (negative control)** | counter removed: the local-failure branch never locks | **killed**, 5 failed / 23 |
| N1b | same, against the real-crypto integration spec | killed, 1 failed / 3 |
| N2 | counter kept in the page (`useRef`) instead of the session | killed |
| N3 | `>` instead of `>=` (bound off by one) | killed |
| N4 | a token refresh resets the count | killed |
| N5 | server 401s counted locally | killed |
| N6 | lock replaced by a local drop (no `/auth/lock`) | killed |
| N7 / N7b | lost reply reported as `network` (unit / page) | killed |
| N8 | every non-2xx treated as definitive (5xx not unknown) | killed |
| N9 | 423 not definitive | killed |
| N10 | malformed 2xx reported as `protocol` | killed |
| N11 | unknown outcome does not lock | killed |
| N12 | guidance hidden after a refused unlock | killed |
| N13 | neither a new unlock nor `clear()` resets | killed |

Not probed alone: removing ONLY the `if (vaultKey)` reset, ONLY the `clear()` reset, or ONLY the explicit
`resetChangePasswordFailures()` after a success. Each of these is covered by the other resets on every
reachable path: a success always ends in `clear()`, and an unlock always follows a `clear()`. Removing just
one of them is therefore an equivalent mutant through the UI. N13 removes two together and is killed.

## Not done / limits

- No real-browser (Playwright) run for this change. The behaviour is covered by jsdom page tests and by
  full-stack integration with real Argon2id/AES-GCM against the real API.
- `POST /auth/lock` after an unknown outcome that WAS committed gets a 401, because the change already revoked
  the tokens. `useLock` treats that as "locked", as designed.
