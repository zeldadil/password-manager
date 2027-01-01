# Evidence — t_3dde3705: production logging (SEC-001 D4 / D5)

Security review t_72879f5b (master `6765249`) found that the Fastify logger was
off outside `development`. In production, `src/index.ts` calls `createServer()`
with no options, so the IV-reuse security event (`routes/resources.ts`,
SEC-001 D4 / ADR-010 §10) and the redacted 5xx lines
(`middleware/error-handler.ts`, SEC-001 D5 / Vector 4) were written nowhere.

## Change

- `apps/services/api/src/logger.ts` (new): `resolveLogger(override, nodeEnv)`.
  - an explicit `logger` option wins;
  - `development` (or unset) → Fastify default (pino JSON, info), unchanged;
  - `test` → off (vitest output; the suites that assert on lines pass a stream);
  - **any other value** (`production`, `staging`, …) → pino JSON on
    `process.stdout`, level `warn`, with pino `redact` paths
    (`req.headers.authorization`, `req.headers.cookie`, `req.body`, `body`,
    `headers.authorization`, …, censor `[REDACTED]`).
  - `NODE_ENV` is read when the server is created (like `getJwtSecret()` and
    the `TRUST_PROXY` warning), not at module load.
- `server.ts`: `const logger = resolveLogger(opts?.logger)`.
- `error-handler.ts` (production branch): the line now carries the **response**
  status (`statusCode` was undefined for a plain thrown `Error`), `method` and
  the route **pattern** (`/api/v1/resources/:id`, never the raw URL, so no id
  and no query string). A 5xx is logged at `error`, anything else at `warn`.
  Message still goes through `redactSecrets`; no stack.
- `tests/auth/prelogin-trust-proxy.test.ts`: the "default logger" cases counted
  only `console.warn`. In production the warning is now the pino JSON line on
  stdout. The cases count both outputs (exactly n in total) and check level 40.

Choices for the ops doc (docs card, AC3): level `warn` (security events and
error lines are warn or above; the info request lines carry URL and client
address and are left out), JSON on stdout, rotation left to the Docker log
driver (compose.yaml sets no `logging:` block, so it is the daemon's default).

## Tests — `apps/services/api/tests/production-logging.test.ts` (12)

- **AC2, real entry point**: migrates a temp DB, spawns `tsx src/index.ts`
  with `NODE_ENV=production` (the Docker CMD path, no logger option), then over
  real HTTP: register, unlock, POST a resource, POST again with the same
  `secretIv` → 409. Stdout holds exactly one `securityEvent:
  resource_secret_iv_reuse` line, level 40, with `operation`, `userId`,
  `vaultId`, `resourceId`. It also holds one 409 line from the error handler,
  with `route: /api/v1/resources`. Every JSON line is level ≥ 40 and there is no
  `incoming request` or `request completed` line. Every non-JSON line is the
  startup banner. The scan of stdout + stderr finds none of: access token,
  refresh token, `authProof`, `verifierSecret`, `salt`, wrapped vault key, its
  IV and tag, either resource's `secretIv`, `secretTag` or `secretCiphertext`
  (base64 **and** hex), the resource `name` body value, the email, the
  string `authorization`, or the string `Bearer`.
- **AC1, in-process production server** (`createTestServer(prefix, {})`, the
  default logger, `process.stdout`/`stderr` captured from before
  `createServer()`):
  - a route that throws an `Error` carrying a token-shaped value → 500, one
    level-50 line `{statusCode: 500, method, route: '/__t3dde3705/boom/:id'}`.
    The message contains `<REDACTED>`. There is no stack, no `err`, and no token,
    body, header, query or path-parameter value in it.
  - IV reuse → a level-40 event; the same forbidden-value scan is empty.
  - the redaction paths: a deliberately careless `request.log.warn({ req: {
    headers, body }, body })` writes `[REDACTED]`, never the header or body
    marker.
- the `resolveLogger` table (production / staging / prod / development / test,
  option precedence, unset `NODE_ENV`).
- static rule: every `{ securityEvent: … }` object in `src/` goes through
  `.warn(`, `.error(` or `.fatal(`, and there is none outside a log call (this
  covers "any future securityEvent" of AC1).

## Files here

| File | Content |
| --- | --- |
| `mutants.sh`, `mutants-output.txt` | control + 10 mutants, all KILLED, src restored identical |
| `probe-replay.sh`, `06-qa-probe-p1-replay.txt` | QA probe P1 of t_72879f5b, unmodified, on this branch |
| `run-checks.sh` | produces 01–05 |
| `01-api-vitest.txt` | api suite: 52 files, 1297 tests passed |
| `02-typecheck.txt` | `tsc --noEmit` exit 0 |
| `03-scan-test-data.txt` | 19 findings, same files as master (t_72879f5b `08-scan-test-data.txt`: 19); none in files of this change |
| `04-gitleaks-branch.txt`, `05-gitleaks-src-nogit.txt` | no leaks |

Mutants (`mutants-output.txt`). Each is KILLED by `production-logging` +
`prelogin-trust-proxy`:

- M0 master's `opts?.logger ?? config.nodeEnv === 'development'`
- M1 production level `info`
- M2 production level `error`
- M3 no `redact`
- M4 logger off for anything but exactly `production`
- M5 5xx at `warn`
- M6 raw `request.url` instead of the route pattern
- M7 the IV event logged at `info`
- M8 the IV event dropped
- M9 unredacted error message

QA probe P1 replay: under `NODE_ENV=test` the probe still passes, because the
logger stays off in test by design. Under `NODE_ENV=production` it now fails
on its own bug assertion: `status=409 bytesWritten=546 securityEventLines=1`,
`logLevel=warn`.

Not done here: the compose smoke (`deploy/smoke/compose-smoke.sh`) does not
assert on container logs; the Docker image runs the same `src/index.ts` path
as the spawned-entry-point test.
