# Evidence — t_347b66a1: API rejects the session → /login (VaultPage, TagsPage)

Follow-up of t_a96da1c1 (qa verdict #1204 condition). Test file:
`apps/web/src/auth/sessionRejection.test.tsx`, unit lane (`pnpm test:unit`).
All logs below are raw Vitest output with ANSI colors stripped and the absolute
checkout path replaced by `<repo>`.

## Finding: the behavior did not exist before this PR

`red-before-fix.log` is the new test run against unmodified master (`ba14898`).
Both cases fail at the first assertion: `expected '/vault' to be '/login'` and
`expected '/tags' to be '/login'`. Cause: both pages built their `ApiClient`
with `getRefreshToken: () => null`, so on a 401 the client never refreshed and
never called `onUnauthorized: expire`. The page only showed an error.

This log was captured with an earlier revision of the test file: the `/login`
heading matcher was `/sign in/i` (later changed to `'Login'`), and the two
"accepted refresh" cases did not exist yet. The failure happens before the
heading check, so the matcher change does not affect this result.

## Fix (production code, Web UI only)

- `apps/web/src/auth/useSessionRequest.ts` (new): runs an API call with the
  session token. On a 401 it calls `session.extend()` once and retries with the
  new token. If the refresh is refused, `extend()` calls `expire()` (clear the
  session, `navigate('/login', { replace: true })`) and rethrows.
- `SessionProvider.extend()` now resolves with the new access token. It used to
  resolve with `void`.
- `VaultPage` and `TagsPage` use the hook. The refresh goes through
  `extend()` → `POST /auth/refresh`, the backend's real route
  (`apps/services/api/src/auth/refresh.ts`, registered without the `/api/v1`
  prefix, bare `{ accessToken, refreshToken, expiresIn }` body). ApiClient's
  built-in refresh posts an envelope to `/api/v1/auth/refresh`, which the API
  does not serve. That is why it stays disabled.

## Criterion 1 — tests green (`green.log`)

`Tests  4 passed (4)`. For VaultPage and for TagsPage:
1. 401 on the screen's read, then a refused refresh: the app lands on `/login`
   with `historyAction === 'REPLACE'`. The read carried `Bearer access-1` and
   the refresh carried `{ refreshToken: 'refresh-1' }`, in that order. The
   session is emptied: navigating back to the screen lands on `/login`, and no
   request after that carries an `Authorization` header.
2. 401, then an accepted refresh: the read is retried with `Bearer access-2`,
   the app stays on the screen, and exactly one refresh request goes out.

## Criterion 2 — negative control (`negative-control.log`)

I deleted the line `      expire()` from the `catch` in `SessionProvider.extend()`
(line 118) and ran the file. Result: `Tests  2 failed | 2 passed (4)`. Both
"refused refresh" cases fail with `expected '/vault' to be '/login'` and
`expected '/tags' to be '/login'`. The two "accepted refresh" cases still pass,
as they should. Afterwards I restored the file from a backup, and `cmp`
confirmed it is byte-identical to the backup.

## Criterion 3 — web suites green (run on the final tree)

| Suite | Command | Result |
|---|---|---|
| unit | `pnpm test:unit` (apps/web) | 36 files, 441 tests passed |
| integration | `pnpm test:integration` (apps/web) | 2 files, 43 tests passed |
| integration (root web lane) | `pnpm test:integration:web` | 3 files, 18 tests passed |
| a11y | `pnpm test:a11y` (apps/web) | 1 file, 21 tests passed |
| typecheck / lint / build | `tsc -b`, `pnpm lint`, `pnpm build` | exit 0 / 0 / 0 |

`node scripts/qa/scan-test-data.mjs` exits 1 with 14 findings. Base master gives
the same output, byte for byte: the known false positives in API/crypto/e2e
files (CLAUDE.md Piège n°7) and `PasswordGeneratorPanel.test.tsx`. None of the
findings is in a file this PR touches.
