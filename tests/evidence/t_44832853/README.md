# t_44832853 — the API refuses to start without JWT_SECRET in production (ADR-012 §6)

Branch `backend/t_44832853-jwt-secret-startup`. All values used by the tests and the smoke script are synthetic and
generated per run; no value is printed.

## Change

`apps/services/api/src/server.ts`: `createServer()` now calls `getJwtSecret()` right after `loadPreloginFakeKey()`
and `loadTrustProxy()`, before `Fastify()` is built. `getJwtSecret()` (unchanged, `src/auth/jwt.ts`) throws
`JWT_SECRET must be set in production` when the variable is absent or empty and `NODE_ENV=production`, and returns
the development fallback otherwise. `src/index.ts` (unchanged) already turns a `createServer()` throw into
`[api] startup refused: <message>` + `process.exit(1)`, and `createServer()` runs before `server.listen()`.

## Acceptance criteria

| AC | Evidence |
| --- | --- |
| 1 — production, absent/empty → exit 1, `[api] startup refused: JWT_SECRET …`, before listen() | `new-tests.txt` (in-process throw + spawned entry point: exit code 1, message, and no ` listening at ` line); `smoke.txt` sections 1–2 |
| 2 — outside production the fallback is unchanged | `new-tests.txt` (development and test without the variable start, `getJwtSecret()` returns the dev fallback); `smoke.txt` section 4; mutant M3 |
| 3 — unit tests + mutant | `new-tests.txt` (10/10); `mutants.txt`: M1 (check removed) KILLED by 5 tests, M2 (empty accepted) KILLED, M3 (no dev fallback) KILLED, M4 (error swallowed) KILLED; `src` restored identical |

## Other files touched

Existing suites that start a production server successfully now set a synthetic signing value
(`tests/auth/prelogin.test.ts` — one test; `tests/auth/prelogin-trust-proxy.test.ts` — the AC2 describe and its
spawned entry point), and restore the variable afterwards. Their assertions are unchanged.

## Checks

- api suite: 50 files, 1279 tests passed; `pnpm typecheck` exit 0 (`api-suite.txt`).
- `node scripts/qa/scan-test-data.mjs`: 18 findings on the branch, the same 18 as `origin/master` (output diff limited
  to the repo-root path and the scanned-file count, 200 → 201).
- `gitleaks detect --log-opts="origin/master..HEAD" --redact`: no leaks found.

## Files

- the mutants script and its output (`mutants.txt`) in this directory
- the smoke script and its output (`smoke.txt`)
- `new-tests.txt`, `api-suite.txt`
