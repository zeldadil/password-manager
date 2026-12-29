# t_5c4529f3 — API integration tests flaky on master push

**Test type:** integration · **Package:** `apps/services/api` · **Fix commit:** 77822b0

## AC1 — Cause (logs of run 52542860182, attempt 1)

Source: `gh api repos/zeldadil/password-manager/actions/jobs/162565161168/logs` (attempt 1)
compared with job 162567075824 (attempt 2, same SHA c1e7cc8).

- All 12 failures have the same error: `Error: Test timed out in 5000ms.` None of them is an
  assertion failure. A lockout or rate-limit leak would show up as an assertion error
  (`expected 401 to be 200`), not as a timeout.
- Each failing test registers and unlocks 1 to 3 users, so it runs 2 to 6 Argon2id derivations
  with the production parameters (64 MiB, t=3, p=4 — `packages/crypto/src/kdf-params.ts`).
- In attempt 1 the KDF-heavy files ran 5 to 15 times slower than in attempt 2. Files without
  a KDF ran at normal speed:

  | file | attempt 1 | attempt 2 |
  |---|---|---|
  | auth/wrong-password.test.ts | 57.7 s (3 failed) | 3.9 s |
  | folders.test.ts | 96.3 s (4 failed) | 15.2 s |
  | resources.test.ts | 104.3 s (5 failed) | 21.4 s |
  | auth/security.test.ts | 27.8 s | 4.7 s |
  | query.test.ts (no KDF) | 26 ms | 19 ms |
  | api total | 112.9 s | 29.0 s |

- Even the tests that passed in attempt 1 were close to the limit: in folders.test.ts, 4.3 s,
  4.9 s and 4.1 s against a 5 s timeout.

**The shared-state hypothesis is refuted.** Each test file creates its own SQLite DB
(`mkdtempSync`) and its own Fastify instance. The lockout counters (`failedAttempts`,
`lockedUntil`) are columns on each user's row. There is no in-memory IP limiter: no
`request.ip` and no `Map` in `src/`. The tests that time out use fresh users with unique emails.

**What the files actually share is the CPU.** Vitest ran the API files in parallel workers
(and `pnpm -r --parallel` also runs `apps/web` alongside them). One Argon2id derivation with
p=4 can use every core of a 4-vCPU runner, so parallel KDF files oversubscribe the CPU, and
per-test latency grows with the number of workers. Local measurement (4 cores, JSON reporter,
slowest test):

| maxWorkers | wall time | slowest test |
|---|---|---|
| 1 | 72 s | 0.79 s |
| 2 | 52 s | 1.40 s |
| default | 49 s | — |

When the runner is also slow (CPU steal, a busy neighbour), the multiplied latency pushes
multi-user tests past 5 s. Tests that time out keep running in the background, which adds to
the contention, so the failures cascade (one of them took 22 s).

### Local reproduction

`taskset -c 0 npx vitest run --maxWorkers=4` simulates a runner where vitest thinks it has
several cores but gets about one. It fails on master in 3 out of 3 runs with the same
`Test timed out in 5000ms` (in security.test.ts and wrong-password.test.ts; which tests fail
varies from run to run, as in CI). Plain `taskset -c 0 npx vitest run` passes, because vitest
then uses 1 worker. The failure comes from oversubscription, not from a lack of CPU.

## AC2 — Fix (isolation, no retry, no timeout bump)

In `apps/services/api/vitest.config.ts`: `fileParallelism: false`. API test files now run one
at a time, so KDF-heavy files no longer compete with each other for the CPU. This change does
not add `retry`, and it does not change `testTimeout` (still the 5 s default), so a real
regression would still fail the run. Nothing changes in production code or in the crypto
parameters.

Cost: the KDF files were already CPU-bound against each other. Locally the api suite takes
72 s instead of 49 s on an idle 4-core host. The files without a KDF take under 1 s in total.

### A/B under the same contention (`taskset -c 0 … --maxWorkers=4`)

```
before1c run1 rc=1 115s timeouts=1  Tests 1 failed | 634 passed (635)
before1c run2 rc=1 116s timeouts=2  Tests 2 failed | 633 passed (635)
before1c run3 rc=1 115s timeouts=2  Tests 2 failed | 633 passed (635)
after1c  run1 rc=0 182s timeouts=0  Tests 635 passed (635)
after1c  run2 rc=0 123s timeouts=0  Tests 635 passed (635)
after1c  run3 rc=0 127s timeouts=0  Tests 635 passed (635)
```

## AC3 — 10 consecutive green `pnpm test:integration` (root, exact CI command)

The host was shared with other agents during these runs (load average 3.5 to 5.6 on 4 cores),
so this was a contended run, not an idle one.

```
run1 rc=0 164s timeouts=0 | api: Tests 635 passed (635) | apps/web: Tests 43 passed (43) | root web: Tests 18 passed (18)
run2 rc=0 88s timeouts=0 | api: Tests 635 passed (635) | apps/web: Tests 43 passed (43) | root web: Tests 18 passed (18)
run3 rc=0 120s timeouts=0 | api: Tests 635 passed (635) | apps/web: Tests 43 passed (43) | root web: Tests 18 passed (18)
run4 rc=0 140s timeouts=0 | api: Tests 635 passed (635) | apps/web: Tests 43 passed (43) | root web: Tests 18 passed (18)
run5 rc=0 90s timeouts=0 | api: Tests 635 passed (635) | apps/web: Tests 43 passed (43) | root web: Tests 18 passed (18)
run6 rc=0 119s timeouts=0 | api: Tests 635 passed (635) | apps/web: Tests 43 passed (43) | root web: Tests 18 passed (18)
run7 rc=0 118s timeouts=0 | api: Tests 635 passed (635) | apps/web: Tests 43 passed (43) | root web: Tests 18 passed (18)
run8 rc=0 75s timeouts=0 | api: Tests 635 passed (635) | apps/web: Tests 43 passed (43) | root web: Tests 18 passed (18)
run9 rc=0 75s timeouts=0 | api: Tests 635 passed (635) | apps/web: Tests 43 passed (43) | root web: Tests 18 passed (18)
run10 rc=0 82s timeouts=0 | api: Tests 635 passed (635) | apps/web: Tests 43 passed (43) | root web: Tests 18 passed (18)
```

Other checks: `pnpm typecheck` (api) is clean. `gitleaks detect --log-opts=origin/master..HEAD`
found no leaks.
