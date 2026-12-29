# t_5c4529f3 — QA review of PR #172 (round 1)

Reviewer: qa (run 2361). Reviewed head: `9dba5798300f160a22d21f280833b86712b5bd4b`
(fix `77822b0` + evidence), base `c1e7cc8` (= `origin/master` at review time).
Diff: `apps/services/api/vitest.config.ts` (+21, `fileParallelism: false` plus a comment) and
`tests/evidence/t_5c4529f3/README.md`. No production, crypto or test-body change.

Result: **pass**. The bounded caveat below does not block.

## AC1 — Cause, checked against the CI logs

I downloaded the logs myself (`gh api …/actions/jobs/<id>/logs`); sha256 values are in
`ci-log-analysis.txt`.

- Run 52542860182, attempt 1, integration job 162565161168: 12 failed tests. All 12 have the
  same error, `Error: Test timed out in 5000ms.`, and none is an assertion failure.
  This matches the handoff.
- Same SHA, same config, attempt 2 (job 162567075824): green. The KDF files ran 5–15x slower
  in attempt 1 (folders 96.3 s vs 15.2 s, resources 104.3 s vs 21.4 s, wrong-password
  57.7 s vs 3.9 s, security 27.8 s vs 4.7 s). Files without a KDF ran at normal speed.
- Shared-state hypothesis: the 3 files each create their own `mkdtempSync` DB. `src/` has no
  `new Map`, no `request.ip` and no rate-limit module. `rate-limit.unit.test.ts` is a pure
  state-machine test. Timeouts are not what a lockout leak produces (a lockout leak gives a
  wrong status code). **Refuted, which agrees with the handoff.**

**Caveat (does not block): the trigger is runner speed; parallelism amplifies it.** Attempts
1 and 2 ran the same config with the same parallelism. Attempt 2 was healthy (slowest
reported test 1.05 s), so parallelism alone does not cause the failure. The slowdown in
attempt 1 was confined to a window (fullflow and tags, also KDF files, finished at normal
speed early in the run). Within folders.test.ts, test times climbed from about 0.35 s to
17 s. The evidence README already names CPU steal / a busy neighbour as the trigger, so the
documentation is honest. The fix takes out the ~N-worker amplifier, not the trigger. Measured
headroom after the fix: the slowest test is 1.32 s in the PR's integration job and 2.09 s in
the unit job (the unit job runs the same api config). That leaves roughly 2.4–3.8x margin
under the 5 s timeout. A runner slowdown above that would still fail, and visibly, since
there is no retry. Remedies such as test-only KDF parameters are a security decision and
out of scope here. If the flake comes back, open a new card.

## AC1 — Local reproduction (A/B, same contention)

`taskset -c 0 npx vitest run --maxWorkers=4` in `apps/services/api`. Node v22.23.5 (CI major).
pnpm 9.12.0 via a corepack shim. Only `vitest.config.ts` was swapped, and its sha256 is in
`ab-configs.sha256.txt`.

```
master run1 rc=1 wall=116s timeouts=1  Tests 1 failed | 634 passed (635)
pr     run1 rc=0 wall=121s timeouts=0  Tests 635 passed (635)
master run2 rc=1 wall=116s timeouts=2  Tests 2 failed | 633 passed (635)
pr     run2 rc=0 wall=134s timeouts=0  Tests 635 passed (635)
```

Master failures, all `Test timed out in 5000ms`, were in security.test.ts:287 and in
wrong-password.test.ts. Removing `fileParallelism: false` is the mutation check, and it makes
the run red under the same contention. So the config line carries the behaviour; it is not
inert.

## AC2 — Fix

`fileParallelism: false` only. I grepped the diff: no `retry`, `testTimeout` unchanged at the
5 s default, no production code touched. No other open PR touches this config.

On the card's wording ("utilisateur, IP ou compteurs propres à chaque test, ou reset entre
fichiers"): per-test users and per-file DBs already exist, so the literal remedy is a no-op.
Serializing files isolates the resource the files actually share, and it meets the "no retry"
constraint. QA accepts that reading. The backend asked architect to confirm it, and that is
architect's call.

Side effect: the api `test:unit` script uses the same config, so the unit job is now serial
too (63.65 s in PR run 52557371967). Cost only, no defect.

## AC3 — Proof

- **10/10** consecutive green root `pnpm test:integration` runs (the exact CI command) on the
  PR head, on a shared host with load average 2.5–7.9 on 4 cores. Every run: api 635/635,
  apps/web 43/43, root web 18/18, 0 timeouts. Transcripts: `root-run1.txt`…`root-run10.txt`,
  summary in `root-summary.txt`.
- PR CI run 52557371967 (event pull_request, head 9dba579): all 10 jobs succeed. The
  integration job has api 635/635 in 51.90 s, 0 timeouts. `mergeStateStatus` is CLEAN.

## Not done / limits

- I re-ran 2+2 A/B runs, not the implementer's 3+3.
- No CI re-runs dispatched: no `workflow_dispatch` side effects.
- The master push run after merge does not exist yet. The merger checks it (R10).
