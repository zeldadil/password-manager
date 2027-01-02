# Evidence — t_05d122b2 (ADR-008 C §14: session lifetime follows AUTO_LOCK_TIMEOUT_MS, 1–60 min)

Base: `origin/master` 20eb2bd (includes the ADR merge d2bf0a4, #311). Review round 2: `origin/master` edb0ea4 merged into
the branch (no conflicts); the runs and mutants below are from round 2 unless marked otherwise.

## What changed

| File | Change |
|---|---|
| `apps/services/api/src/config.ts` | `parseAutoLockTimeoutMs()` (unset/empty/blank → 900000; a decimal integer 60000–3600000 → that value; anything else throws a fixed message naming the variable and the range, never the value), `loadAutoLockTimeoutMs()` (validates + installs, called by `createServer()`), `accessTokenTtlSec()` = `ceil(D / 1000)`. `config.autoLockTimeoutMs` is now a getter on the installed value. |
| `apps/services/api/src/server.ts` | `createServer()` calls `loadAutoLockTimeoutMs()` after `loadRegistrationEnabled()`, before the server exists. `src/index.ts` then prints `[api] startup refused: AUTO_LOCK_TIMEOUT_MS …` and exits 1 (existing catch). |
| `apps/services/api/src/auth/unlock.ts`, `refresh.ts` | `ACCESS_TOKEN_TTL_SEC = 15 * 60` removed from both files. The token's `exp` and the `expiresIn` in the response come from one `accessTokenTtlSec()` value per request. |
| `README.md`, `docs/development/setup.md`, `.env.example` | `AUTO_LOCK_TIMEOUT_MS` rows: the range, refusal at startup, "runs from the unlock or the last extension; ordinary activity does not reset it", same delay as `expiresIn`, and (setup.md) the D = 1 min sentence (criterion 6). |
| `apps/services/api/tests/auth/session-lifetime.test.ts` | new: AC1/AC3 + criterion 4 (simulated clock). |
| `apps/services/api/tests/auto-lock-config-startup.test.ts` | new: criteria 2 and 5 (unit, in-process `createServer()`, spawned `src/index.ts`). |
| `apps/services/api/tests/auth/rate-limit.unit.test.ts` | its 3 tests that checked `parseInt(...) \|\| default` now call `parseAutoLockTimeoutMs`. |

Why `ceil`: the card allows any integer from 60000 to 3600000, so D need not be a whole second. Rounding up keeps
exp ≥ lastUsedAt + D. qa's spike (attachment 613 on t_d4f78c48) found 0 bypasses for both floor and ceil with
last_used_at in whole seconds. Only ceil still holds the inequality by itself, and the pin test checks that.
Round 2 (qa Q1): the pins now compare against a written-out TTL per row, and D = 90.4 s was added. round(90.5) =
ceil(90.5) = 91, so 90.5 s alone could not tell ceil from round-to-nearest. With 90.4 s, round gives 90 (exp 0.4 s
before lastUsedAt + D) and the pin fails (M13).

## Criteria → tests

| Criterion | Test (file › describe › it) | Result |
|---|---|---|
| 1 `expiresIn` and the token lifetime come from D, no 900 left | session-lifetime › AC1/AC3 (5 min, 30 min) › unlock … / refresh …: `expiresIn === D/1000`, `exp - iat === expiresIn`. Default case: `expiresIn === 900` with the variable unset. `grep -rn "15 \* 60\|900" src/auth/unlock.ts src/auth/refresh.ts` → nothing. | pass |
| 2 validated at startup, message names the variable | auto-lock-config-startup › parse (15 invalid values, fixed message) › createServer() throws (same 15) › real entry point: `abc`, `3600001` → exit 1, `[api] startup refused: AUTO_LOCK_TIMEOUT_MS must be …`, never ` listening at ` | pass |
| 3 D = 5 and 30 min, simulated clock: expiresIn = D, refused just after, banner in the last 60 s; refresh moves the deadline | session-lifetime › AC1/AC3 × {5 min, 30 min} × unlock offsets {+0 ms, +750 ms}: GET 200 at the banner start and at the last accepted instant, GET 401 + refresh 401 "idle" 1 ms later; banner start (web formula: expiresAt = receivedAt + expiresIn·1000, visible while 0 < ceil(left/1000) ≤ 60) is ≤ 60 s and ≥ 59 s before the last accepted instant. Extend-session case: same after a refresh, and requests in between do not reset the delay. | pass |
| 3 mutant 900 turns a test red | M1, M1u, M1r below | killed |
| 3 (round 2, qa Q11) `GET /auth/status` uses the same deadline | session-lifetime › AC1/AC3 × {5, 30 min} × {+0, +750 ms}: `/auth/status` 200 at the last accepted instant, 401 1 ms later | pass |
| 4 exp ≥ lastUsedAt + D, boundary test (qa spike) | session-lifetime › criterion 4 × {30 min, 5 min, 90.5 s, 90.4 s} › pins (raw `last_used_at` = floor(unlock, s) = iat; exp = iat + the written-out TTL 1800/300/91/91 s; token accepted at exp·1000 + 999 ms, refused at (exp+1)·1000) › sweep (8 sub-second offsets × 63 instants: ±1.5 s / 50 ms around the deadline, plus ±1 ms; 0 "401 then refresh 200" and the exact verdict 200 ≤ deadline < 401) | pass |
| 5 unset/empty = 15 min, set + invalid = refusal; all three cases | auto-lock-config-startup › parse: unset/empty/blank → 900000 › createServer: unset/empty → 900000, `/health` 200 › entry point: unset/empty/valid → listening; invalid → exit 1 | pass |
| 6 D = 1 min sentence | `docs/development/setup.md` §3 row `AUTO_LOCK_TIMEOUT_MS` | done |
| 7 remove "With the default delay" in docs/user after the merge | docs follow-up card (parent: this card), so that it runs after the merge | handed off |

## Runs (this branch, agent host)

- `api-suite-log.txt` (round 2): `pnpm typecheck` exit 0, then `vitest run`: 61 files, **1515 tests passed** (round 1:
  1513; +2 = the 90.4 s pins and sweep).
- `new-tests-verbose-log.txt` (round 2): the three touched suites, 90 tests, verbose.
- `integration-web-log.txt` (round 1; round 2 changes only api test code): root `pnpm test:integration:web`, 10 files, 47 passed.
- `node scripts/qa/scan-test-data.mjs`: PASS, 0 findings (1 existing waiver).
- `npx -y markdownlint-cli2@0.14.0 README.md docs/development/setup.md`: 0 errors.

## Mutants — `mutants-run.txt` (produced by the mutants script in this directory; one log per mutant)

16 of 16 killed (round 2 run: 97e35b7 plus the round-2 test changes, then committed). `src` was restored byte-for-byte
(diff -r against the backup).

| Id | Mutant | Killed by |
|---|---|---|
| M1 | `accessTokenTtlSec()` returns 900 | AC3 5/30 min, pins, sweep (256 bypasses at 30 min) |
| M1u / M1r | 900 on unlock only / refresh only | AC3 unlock tests / AC3 refresh tests |
| M2 | strict exp check (`exp <= now`) | pins (inclusive second) **and** the sweep: bypass at `dt = 0` (token 401 while the session is still accepted, then refresh 200) |
| M3 | `last_used_at` in milliseconds (`timestamp_ms`) | pins (raw column ≠ floor-seconds, iat < lastUsedAt) and the sweep's exact deadline (`frac=1ms dt=1ms got 200`). Note: with ceil and an inclusive exp, M3 alone creates no bypass (exp·1000 + 999 ≥ floor(T0) + D + 999 ≥ T0 + D). The pins are what make it fail, as criterion 4 asks. |
| M4 | TTL rounded down | pins (D = 90.5 s: expiresIn 90 ≠ 91) |
| M5 | invalid value silently → 15 min | config startup tests |
| M6 | `createServer()` does not load the variable | every D ≠ 15 min test, and the refusals |
| M7 / M8 | bounds 24 h / 1 s | out-of-range cases |
| M9 | `parseInt` parsing | `300000abc`, `3e5`, `300000.5`, … |
| M10 | empty value refused | criterion 5 empty cases |
| M11 | auth-guard idle check `>=` | AC3 "accepted at the last instant" and the sweep verdicts |
| M12 | refresh idle check 1 s late | AC3 refresh-after-deadline 401 and the sweep (bypasses) |
| M13 (qa Q1) | TTL `Math.round` instead of `Math.ceil` | criterion 4 pins, D = 90.4 s: `expected 90 to be 91` (1 test; it survived the round-1 suite) |
| M14 (qa Q11) | `GET /auth/status` idle check `>=` (auth/lock.ts, not changed by this PR) | AC3 `/auth/status` 200 at the last accepted instant (4 tests) |

## Not done here (scope)

- `apps/web/src/constants.ts` still has an unused `AUTO_LOCK_TIMEOUT_MS = 15 min` ("must match server config"). The
  banner reads `expiresIn` (SessionProvider.tsx), so this has no effect. It is frontend scope.
- `tests/e2e/web/session-expiry.spec.ts` has a header comment that names `ACCESS_TOKEN_TTL_SEC` and 15 min. With the
  default delay, that behaviour is unchanged. It is qa scope.
