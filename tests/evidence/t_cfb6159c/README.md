# QA review — PR #278 (API production logging docs)

Reviewer: qa, review run 2706, round 1 (artifact lens, plus execution of every runtime claim).
PR head `1ce70c8c150c2376b0549a59eeba561ae5c070d8`, base master `aa80fa1417ab8b87a5e8a70dedc3890d3569e9dd`
(the PR head already contains master: merge-base = master tip, so the merged tree = PR head).
Fresh clone from GitHub, not the implementer's checkout. Node 22.23.4, pnpm 9.12.0,
`pnpm install --frozen-lockfile`.

## Result: pass

| Acceptance criterion | Evidence | Result |
|---|---|---|
| AC1 — no sentence says the logger is off in production | grep over every tracked `*.md` outside `tests/evidence/` (`checks-transcript.txt`, plus the wider grep in the verdict comment): the only remaining hits are the two new, correct sentences (setup.md:265 "off only under `NODE_ENV=test`", setup.md:300 "only when the logger is off (explicit `logger: false` in a test)"). The old setup.md sentence "only on when `NODE_ENV=development`" is gone. ADR-012 carries no logging claim. | pass |
| AC2 — level, format, stdout, Docker rotation, alert filter, SEC-001 D4, t_3dde3705 | setup.md §9.9, README Logs paragraph, deployment-diagram row. Each statement checked against the source (`logger.ts`, `middleware/error-handler.ts`, `routes/resources.ts`, `server.ts`, `index.ts`, `migrate.ts`, `compose.yaml`, `Dockerfile`) and then against the real entry point (`probe-transcript.txt`) and Docker (`docker-transcript.txt`). | pass |
| AC3 — markdownlint 0.14.0 clean | `npx markdownlint-cli2@0.14.0` with the repo config (41 files, the CI docs-lint scope): 0 errors. Link check `validate-docs.mjs --checks=links --all-md`: 44 ok, PASS. | pass |

## Runtime claims, reproduced (`probe.sh` → `probe-transcript.txt`)

The real entry point `tsx src/index.ts` on a migrated scratch DB, once per `NODE_ENV`, with 4 requests each:
`GET /api/v1/resources/:id?q=<needle>` with a random `Bearer` (401), `GET /no-such-path-<needle>` (404),
`GET /health` (200), `POST /auth/prelogin` with a body needle (400). Secrets and needles generated with
`openssl rand` at run time, never printed; the transcript shows only their match counts.

| NODE_ENV | What the doc says | Observed |
|---|---|---|
| `production`, `TRUST_PROXY` unset | warn JSON; TRUST_PROXY warning as a level-40 JSON line; one warn line per 4xx; `route` a pattern, absent on an unknown path; no request lines, no stack | 4 JSON lines, all level 40: TRUST_PROXY warning + 401 (`route` `/api/v1/resources/:id`), 404 (no `route`), 400 (`route` `/auth/prelogin`). 0 `incoming request`/`request completed`, 0 `stack`, 0 hits for bearer / query / body / JWT / prelogin key / `authorization`. Banner plain text. |
| `production`, `TRUST_PROXY=172.31.250.2` (the compose value) | "Not written by the Docker stack: compose.yaml sets TRUST_PROXY" | 3 JSON lines, no TRUST_PROXY line. `compose.yaml` sets `TRUST_PROXY: 172.31.250.2` literally. |
| `staging` | warn logger; PRELOGIN_FAKE_KEY warning as a level-40 JSON line | 4 level-40 lines incl. the PRELOGIN warning; no request lines, no leaks. |
| `development`, unset | Fastify default, info, one line per request and response with the URL | 11 level-30 lines incl. 5 `incoming request` + 5 `request completed`; the query needle appears (URL), as the doc says. |
| `test` | off | 0 JSON lines. |

Security event (`resource_secret_iv_reuse`): not triggered through Docker or the live entry point (same as the
author). Verified by code reading (`request.log.warn({ securityEvent, operation, userId, vaultId, resourceId })`,
level 40, `reqId` from the request child logger; the 409 error line comes from `server.log`, hence no `reqId` —
both exactly as in the doc's example) and by `tests/production-logging.test.ts` on the PR head: 12/12 pass.
The doc's example 409 `msg` (`secretIv already used in this vault`) survives `redactSecrets` unchanged (the
`iv\s\S{8,}` pattern needs 8+ chars after "Iv "; "already" has 7).

## Docker claims (`docker.sh` → `docker-transcript.txt`)

Docker Engine 29.8.0, Compose v5.5.1, no `/etc/docker/daemon.json`: default driver `json-file`;
`LogConfig` `{"Type":"json-file","Config":{}}` with no options and `{"max-file":"3","max-size":"10m"}` with
`--log-opt`; `compose.yaml` alone renders no `logging:` block; with the override (text extracted from the doc,
`diff` identical) `docker compose config` shows the `logging:` block on `api`; `docker compose logs` accepts
`--no-log-prefix`. Not run (same as the author): a real rotation, the `daemon.json` route, log deletion on
container removal (documented Docker behaviour, labelled as not reproduced in the doc).

## CI

`gh pr checks 278` on head `1ce70c8`: all 13 checks pass (docs-lint, e2e, secret-scan, unit, integration, …).
PR state OPEN, MERGEABLE, CLEAN.

## Non-blocking notes

1. `NODE_ENV=` (empty string) selects the warn production logger (config's `?? 'development'` does not catch
   an empty string; banner shows `()`). The doc's "any other value" covers it literally; a reader may read
   "empty" as "unset". Observed in `probe-transcript.txt`, case `empty`. Note only.
2. Outside this card's scope, seen while probing: under `development` the error handler logs every 4xx at level
   50 with a stack trace. The doc makes no claim about dev error lines. Note only.
3. Pre-existing and already flagged by docs: `deployment-diagram.md` still marks `TRUST_PROXY` as planned
   (line 38 and the mermaid node). Architect's call whether it gets a card.
4. ADR-012 §4 sentence suggested by docs (card comment) — architect's decision; not required by the ACs.

## Files

- `probe.sh`, `probe-transcript.txt` — entry-point runs per NODE_ENV (scratch paths replaced by `<scratch>`).
- `checks.sh`, `checks-transcript.txt` — markdownlint (PR head + master-blob control), link check, AC1 grep,
  production-logging spec.
- `docker.sh`, `docker-transcript.txt` — Docker and compose checks.
