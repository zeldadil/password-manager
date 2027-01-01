# QA independent review — t_3dde3705 / PR #276 (round 1)

Reviewer: `qa`, 2027-01-01. Reviewed head: `a51a1630d46f141875f49325e9d2270ac37e7619`
(PR #276, based on current master `11030685a0dfcd2e707d9f39db217a8fe773ba1d`; merge = fast-forward).
Node v22.23.x (CI major), pnpm 9.12.0, fresh `pnpm install --frozen-lockfile`.

This directory is reviewer evidence on branch `qa/evidence-prod-logging-review`, not part of the PR.

## Result: QA-VERDICT pass-with-conditions

| AC | Verified by | Result |
|---|---|---|
| AC1 production writes security events + 5xx, JSON, redacted, >= warn | diff read; real entry point spawned with `NODE_ENV=production` (probes Q1-Q3); 18 QA mutants | met |
| AC2 production-like server: IV event on output, scan finds no token/proof/IV/ciphertext | `production-logging.test.ts` re-run; QM1-QM3 inject IV (base64), auth header, ciphertext (hex) into the event: the scan kills all three | met, scan non-vacuous |
| AC3 ops doc | delegated to docs card t_cfb6159c (card body allows it), which carries the exact choices; not yet done | condition |

## Execution (files here)

- `focused-vitest.txt`: production-logging + prelogin-trust-proxy, 42/42 pass.
- `typecheck.txt`: `tsc --noEmit` rc 0.
- `full-api-suite-summary.txt`: api 52 files, 1297/1297 pass (same count as CI).
- `ci-unit-excerpt.txt`: CI run 53143697517 unit job ran both new/changed spec files (12 and 30 tests).

## Mutants (`t3dde-qa-mutants.sh` -> `qa-mutants-out.txt`)

Control green; src restored byte-identical; `git status` clean afterwards. 16/18 killed, 0 timeouts.

- Killed: QM1-3 (secret values added to the IV event), QM7/QM8/QM9 (top-level `headers.*` / `body` redact paths),
  QM12 (`>= 500` -> `> 500`), QM13 (4xx at error), QM14 (old `error.statusCode` source), QM15 (raw URL field),
  QM16 (no explicit stream), QM17 (logger on under `test`), QM18 (no `method`).
- QM4/QM5/QM6 (`req.headers.authorization`, `req.headers.cookie`, `req.body`) are killed only by the table test
  that lists the paths (a constant check). Behaviourally they are equivalent today: Fastify's default `req`
  serializer never emits headers or body, so the careless-log test stays censored without them.
- Survived: QM10 (`request.*` paths) and QM11 (`res.headers["set-cookie"]`). Defence-in-depth paths with no call
  site; the API sets no cookie. Bounded caveat, not blocking.

## Probes of hypotheses (all on the real entry point, NODE_ENV=production)

- Q1/Q2 (`qa-probe-t3dde3705.test.ts`, `q1-q2-db-locked-out.txt`): hypothesis "a DB failure logs drizzle's
  `Failed query ... params: ...` (secret values) at error". **Refuted on this stack**: drizzle 0.45 wraps errors in
  `DrizzleQueryError` only on the async `queryWithCache` path; the better-sqlite3 driver is synchronous and throws
  the raw `SqliteError` (`database is locked`). No body value, email, IV/tag/ciphertext bytes or token in the capture.
  Caveat: moving to an async driver (libsql/pg) would put query params into the 5xx message, and `redactSecrets`
  would not catch them. Revisit the 5xx redaction at any driver change.
- Q3 (`qa-probe2-t3dde3705.test.ts`, `q3-malformed-json-out.txt`): hypothesis "a malformed JSON body puts a V8
  `SyntaxError` source snippet (body fragment) into the 400 warn line". **Refuted**: Fastify 5 replaces it with
  `Body is not valid JSON but content-type is set to 'application/json'`. No marker in the capture.
- Q1b (`qa-probe3-t3dde3705.test.ts`, `q1b-db-locked-all-lines-out.txt`): side finding, **pre-existing, outside the
  diff**. With the DB locked, an authenticated `POST /api/v1/resources` returns **401** after 5020 ms, logged as
  `level 40 statusCode 401 "Missing or invalid access token"`: `requireActiveSession` swallows the
  `currentTokenGen()` DB error in `verifyJwtAuth`. An incident therefore leaves a trace, but as a 401 warn instead
  of a 5xx error. Follow-up card t_5679e181 (backend, triage, severity Low).

## Recommendation for architect (no card opened)

Production now writes one warn line per 4xx, including unauthenticated 404/401/429. `compose.yaml` has no
`logging:` block, so Docker's default json-file driver keeps the log with no rotation. Consider a
`logging: {driver: json-file, options: {max-size, max-file}}` block in compose, beyond the documentation that
t_cfb6159c covers.
