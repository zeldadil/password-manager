# Evidence — t_9a736039 (BE-OPB-4): `POST /auth/prelogin`

Normative reference: `architecture/adr/ADR-008-auth-protocol-pm-v1.md`, Part A §3.1, §3.1.1, §6.3;
Part C prevails (C §2: `preloginFakeKey` is not rotated on a schedule). All data is synthetic: keys and register
bodies are random bytes generated at test time, `.test` domains, RFC 5737 TEST-NET addresses.

## What was built

| File | Role |
|---|---|
| `apps/services/api/src/auth/prelogin.ts` | Route, identifier normalization, A §3.1.1 fake parameters |
| `apps/services/api/src/auth/prelogin-key.ts` | `PRELOGIN_FAKE_KEY` loading, fail-closed in production |
| `apps/services/api/src/auth/ip-rate-limit.ts` | In-memory fixed-window limiter, 20 per 60 s per IP |
| `apps/services/api/src/server.ts` | Loads the key before building the server, passes it to the auth plugin |
| `apps/services/api/src/auth/index.ts` | Registers `preloginPlugin` |
| `apps/services/api/src/index.ts` | `main()` failure → `[api] startup refused: <message>` and exit 1 |
| `apps/services/api/tests/auth/prelogin.test.ts` | Integration + security, 29 tests |
| `apps/services/api/tests/auth/prelogin-unit.test.ts` | Unit, 26 tests |

## Acceptance criteria → evidence

| AC | Test(s) in `prelogin.test.ts` unless noted | Output |
|---|---|---|
| AC1: 200 in all cases with `salt`, `kdfParams`, `verifierSecret` | "known account (by email)", "known account (by username, mixed case and padded)", "unknown account: 200 …" | `prelogin-tests.txt` |
| AC2: deterministic fake params from `preloginFakeKey`, identifier lowercased and trimmed, byte-identical | "values equal an independent HMAC-SHA256 recomputation", "repeated calls are byte-identical", "identifier is lowercased and trimmed", "values depend on the key"; unit: `deriveFakePreloginParams` block (nearest alternatives: swapped prefixes, HMAC tail, key/message swap, Latin-1) | `prelogin-tests.txt` |
| AC2: same shape for known / unknown | "known and unknown replies have the same shape: keys, order, lengths, headers" (same header set, `content-length`, body equal after masking the two base64 values) | `prelogin-tests.txt` |
| AC2: key from server config, never logged, startup refused in production if missing | "production without the key: createServer() refuses to start", "malformed key … refused in every environment, value not echoed", "logs (trace level, whole capture since startup) never contain the key …"; real process: `startup.sh` | `prelogin-tests.txt`, `startup-output.txt` |
| AC3: 20/min per IP, then 429, `failed_attempts` untouched | "requests 1..20 → 200, 21st → 429 …", "the limit is per IP", "the window resets after one minute", "malformed requests count too", "never touches failed_attempts / locked_until, even past the limit" (30 calls: 20 × 200, 10 × 429, row unchanged) | `prelogin-tests.txt` |

## Mutation check — `mutants.sh` → `mutants-output.txt`

15 mutants, 15 killed: no lowercase, no trim, swapped prefixes, salt from the HMAC tail, fresh randomness per call,
known account gets fake params, 21/min, window never resets, one global limiter key, prelogin bumps
`failed_attempts`, no production check, key length not enforced, key logged at startup, identifier logged, limit
moved after validation. The script restores the sources and checks it with `cmp` (last 3 lines of the output).

## Other runs (this branch, local)

- `api-full-suite.txt`: `apps/services/api` full suite, 31 files, 781 tests passed (master baseline 726; +55).
- `integration-web.txt`: root `tests/integration/web`, 18/18 passed. One earlier local run showed `1 failed | 17 passed`.
  The failure detail was not captured, and 8 later runs passed 18/18. These suites drive the legacy unlock with
  Argon2id, and prelogin is not called there.
- `typecheck.txt`: `tsc --noEmit`, exit 0.
- `scan-test-data.txt`: 14 findings, the same FAIL list as `origin/master` (14). Both new test files are clean.
- gitleaks on the branch range: see the PR body.

## Decisions recorded (not new crypto)

- Key format: `PRELOGIN_FAKE_KEY` = standard padded base64 of exactly 32 bytes (`openssl rand -base64 32`). A
  malformed value is refused in every environment. Outside production an unset key gives a random per-process key
  (stable until restart, warning names the variable only); unlike the JWT dev fallback, no fixed key is in the repo.
- Malformed body (identifier missing, not a string, empty after trim, > 320 chars) → ADR-004 400. This depends on
  the request only, never on account existence.
- Client IP = `request.ip` (socket address; `trustProxy` is not enabled). Limiter state is per process, in memory.
- The limiter runs in `onRequest`, so malformed requests count toward the 20.
- A locked-out account still gets its real parameters: lockout is a prove-step rule (A §6.2), and prelogin never
  reads or writes the lockout columns.
