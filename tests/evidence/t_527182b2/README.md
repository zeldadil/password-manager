# t_527182b2 — evidence: abuse controls on `POST /auth/register`

Gap from security review t_72879f5b (severity Low): `/auth/register` answers
409 for an existing email/username, has no rate limit and is open to the whole
LAN. Decision by architect (card comment, 2027-01-01): **keep the 409**, add
(1) a per-IP rate limit on `/auth/register` using the same mechanism and key as
prelogin (`TRUST_PROXY`-aware), and (2) `REGISTRATION_ENABLED` (default true;
false = generic 403).

## What changed

| File | Change |
|---|---|
| `apps/services/api/src/auth/register.ts` | `onRequest` hook (before body parsing): `REGISTRATION_ENABLED=false` → 403; then `createFixedWindowLimiter` keyed by `rateLimitKey(request.ip)`, 20 per 60 s, 429 + `Retry-After`. Own limiter instance (separate budget from prelogin). |
| `apps/services/api/src/auth/registration-config.ts` | New. Parser: unset/empty/`true` → open, `false` → closed (trimmed, case-insensitive), anything else throws (the value is not echoed). |
| `apps/services/api/src/server.ts`, `src/auth/index.ts` | `createServer()` reads the variable after the JWT check and passes it to the plugin. TRUST_PROXY startup warning now says the bucket applies to prelogin and register. |
| `compose.yaml`, `.env.example` | `REGISTRATION_ENABLED: ${REGISTRATION_ENABLED:-}` passed to the API container; documented in the Docker section of `.env.example`. |
| `apps/services/api/tests/helpers/client-ip.ts` + 6 suites | Registration fixtures send each request from its own RFC 5737 address (`nextClientIp()`), because those suites register more than 20 accounts on one server. |
| `apps/services/api/tests/auth/register-abuse.test.ts` | New suite, 34 tests (below). |

## Tests (`register-abuse.test.ts`)

- AC1 limit: 1..20 → 201, 21st valid body → 429 + `Retry-After` in 1..60 +
  ADR-004 envelope `RATE_LIMITED`, no row written; 409 probes count (20 × 409,
  then 429 with no "already exists" text); 400s count; malformed JSON after the
  limit → 429 (checked before parsing); per IP; window resets after 60 s (fake
  Date); separate budget from prelogin in both directions; TRUST_PROXY: two XFF
  clients behind a listed proxy → two buckets, forged leftmost XFF entry stays
  in the bucket; same IPv6 /64 → one bucket, another /64 → own bucket; without
  TRUST_PROXY a forged XFF is ignored; a throttled valid body's `authProof`
  never reaches the logs.
- AC2 `REGISTRATION_ENABLED`: parser table (open / closed / 8 refused values,
  error names the variable, never the value); server unset/true → 201; false →
  403 with the standard message and code `FORBIDDEN`, no reason, no row;
  malformed/empty/25 valid bodies from one IP → always 403 (never 409/429);
  existing accounts still prelogin + unlock; invalid value → `createServer()`
  throws.
- AC3: the 409 is still returned under the limit (in the probe test).

## Results (local, this branch)

- `pnpm typecheck` (api): clean.
- api `npx vitest run`: **1331 passed / 1331** (master: 1297; +34 new).
- `pnpm run test:integration:web`: 38/38; `apps/web` `test:integration`: 50/50.
- Negative controls: `mutants.sh` → `mutants-output.txt`: **11/11 killed**
  (limiter off, switch ignored, raw IP key, checks moved to preHandler, limit
  21, invalid value fails open, any non-true closes, no lowercasing, 403 with a
  reason, server ignores env, key ignores TRUST_PROXY); `src` restored.
- `node scripts/qa/scan-test-data.mjs`: 19 findings on master and on the branch
  (no new finding).
- `gitleaks protect --staged --redact`: no leaks.
- `docker compose config` with `REGISTRATION_ENABLED=false` → `"false"` in the
  api environment; unset → `""` (open).

Not run locally: Playwright e2e (WebKit cannot launch on the agent host); the
CI `e2e` job is the evidence. E2E registers at most a few accounts per test and
its auto fixture advances the server clock past the 60 s window before each
test, so the register limit is not reached.
