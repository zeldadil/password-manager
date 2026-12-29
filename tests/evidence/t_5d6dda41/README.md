# Evidence — t_5d6dda41: single-flight `extend()` + `expire()` without a refresh token

Follow-up of t_347b66a1 / PR #177 (architect review 1226, qa condition #1231).
Test file: `apps/web/src/auth/sessionExtend.test.tsx` (unit lane, `pnpm test:unit`).
All logs are raw Vitest/tsc/eslint output with ANSI colors stripped and the
checkout path replaced by `<repo>`. Saved as `.txt` because the repo ignores
`*.log`.

## The problem

`useSessionRequest` calls `SessionProvider.extend()` on every 401. Two requests
rejected at the same time each called `POST /auth/refresh` with `refresh-1`. The
API rotates refresh tokens and revokes the old one
(`apps/services/api/src/auth/refresh.ts`), so the second refresh was refused and
the user was sent to `/login`. Separately, `extend()` with no refresh token threw
`No refresh token` without calling `expire()`: the user stayed on a dead screen.

## Fix (`apps/web/src/auth/SessionProvider.tsx`, Web UI only)

- `extend()` is single-flight: the refresh in flight is kept in a ref, and
  concurrent callers get the same promise. The ref is reset when it settles.
- The refresh token is read from a ref that `login()`/`clear()` keep in sync (the
  only token mutators), not from render state. A caller holding an `extend()`
  from an earlier render (a 401 that lands after a refresh already rotated the
  tokens) presents the rotated token, never the revoked one. Both refs are JS
  memory only (SEC-001); nothing is persisted or logged.
- With no refresh token, `extend()` calls `expire()` (session cleared,
  `navigate('/login', { replace: true })`) and rejects with `No refresh token`.

## Tests (`sessionExtend.test.tsx`)

The fetch stub models the API's rotation: `refresh-N` is accepted once and
rotated to `access-(N+1)`/`refresh-(N+1)`; any other refresh token is refused.
The starting `access-1` is expired: data reads succeed only with a token issued
by a refresh. Tokens are synthetic placeholders; no request leaves the test.

1. Two concurrent 401s (two simultaneous `sessionRequest` calls): exactly one
   `POST /auth/refresh` with `refresh-1`; `/resources` and `/tags` each go out
   with `Bearer access-1`, then are replayed with `Bearer access-2`; both
   fulfilled; still on `/screen` (no `/login`). — criterion 1
2. A 401 that lands after the first refresh completed: refresh bodies are
   `refresh-1` then `refresh-2` (never `refresh-1` twice); both fulfilled; no
   `/login`.
3. `extend()` with no refresh token: rejects with `No refresh token`, lands on
   `/login` with `historyAction === 'REPLACE'`, session emptied (`accessToken`,
   `refreshToken` null, `active` false), no fetch made. — criterion 2

## Files

| File                   | What it shows                                                                                                                                                                                                                                                                                                                                        |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `red-before-fix.txt`   | The new tests on unmodified master (`5ae3ad1`): 3 failed. Test 1: two refresh bodies instead of one. Test 2: `refresh-1` presented twice. Test 3: `expected '/screen' to be '/login'`. Captured before `prettier --write` reformatted the test file, so the source line numbers in this log differ from the committed file; assertions are the same. |
| `green.txt`            | The new tests with the fix: `Tests 3 passed (3)`, exit 0.                                                                                                                                                                                                                                                                                            |
| `negative-control.txt` | Criterion 3. N1 removes the promise sharing (`if (inFlightRef.current) return inFlightRef.current`): test 1 fails, with two refresh bodies. N2 removes `expire()` from the no-token path: test 3 fails (`expected '/screen' to be '/login'`). The file is restored after each mutation (`tree restored: yes`, sha256 check).                         |
| `qa-probe-259.txt`     | qa's race probe (attachment 259 on t_347b66a1), copied verbatim, run, then removed: `QA-PROBE refreshes=1 … landed=/p`. Before the fix qa recorded `refreshes=2` (both `refresh-1`) and `landed=/login` (attachment 257 on t_347b66a1, line 38).                                                                                                     |
| `full-suite.txt`       | `apps/web`: `test:unit` 444/444 (37 files), `test:integration` 43/43, `test:a11y` 21/21, `typecheck` exit 0, `lint` exit 0 (web and repo root).                                                                                                                                                                                                      |

Lint: 6 warnings, 0 errors. All 6 also exist on master, which has 7: the one
removed is the `exhaustive-deps` warning on the old `extend` (`state`).
