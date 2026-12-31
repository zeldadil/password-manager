# t_d1de2712 — de-flake "5 wrong change attempts lock the account"

Target: `apps/services/api/tests/auth/change-password.test.ts`, the test
`${MAX_FAILED_ATTEMPTS} wrong change attempts lock the account: …`.
It failed once on master 764642b with "Test timed out in 5000ms" (run
52961197878, attempt 1, job `integration`, 5327 ms). The re-run was green.

Host: 4 vCPU Ubuntu VM, ext4. Node 22, vitest from the lockfile. Base: master
48cfa90 (764642b plus t_44832853, which does not touch this file or route).

## AC1 — measured duration and the dominant step

### 20 runs of the file, master code (`data/summary-baseline-master.txt`)

| Lockout test | min | median | max |
| --- | --- | --- | --- |
| master, 20 runs | 61.9 ms | **85.3 ms** | **184.3 ms** |

Per-run values: `data/runs-20x3.csv`, series `master-764642b+48cfa90`.

### CI history (`data/ci-history-60-jobs.txt`)

These are the last 60 `integration` jobs of `ci.yml` (latest attempt of
each run, all branches). In all 60, vitest did not print the lockout test.
It prints a passing test only when the test is slower than 300 ms, so the
test took less than 300 ms in every one of those jobs. The whole file took
1983 / 3302 / 6024 ms (min / median / max). The failing attempt is the
only known outlier. In that same attempt, KDF-free sibling tests in the
file were also abnormally slow: "a successful change after failures resets
failed_attempts" took 3041 ms, and "unknown field" (a 400 path) took 480 ms.
No other package was running then: `apps/web` had already finished at
12:04:34, and the file ran from 12:04:44 to 12:04:58.

### Which step dominates (`scripts/lock-timing-probe.test.ts.txt`, `data/probe-*.json`)

The card assumes "expensive derivation and verification". That is not what
this test does. The test uses `syntheticAccount()` and `syntheticChange()`,
which build random proofs. Neither client nor server derives a key: the
server only computes one HMAC-SHA256 plus `timingSafeEqual` per request
(`src/auth/verify-proof.ts`). So no KDF parameter applies to this test.

The probe replays the test's exact steps 20 times and times each step:

| Step (median of 20) | default | `synchronous=OFF` | default + fsync load | `synchronous=OFF` + fsync load |
| --- | --- | --- | --- | --- |
| register (1 write tx) | 16.4 ms | 2.6 ms | 20.1 ms (max 3763) | 2.5 ms |
| 5 wrong changes (5 write tx) | **69.2 ms (77%)** | 8.0 ms | **529.9 ms (max 3405)** | 7.4 ms |
| locked change + locked unlock (no write) | 2.3 ms | 2.3 ms | 2.3 ms | 2.1 ms |
| row reads | 0.8 ms | 0.8 ms | 0.9 ms | 0.8 ms |
| **total** | **90.3 ms** (max 127.5) | 15.7 ms | **1130.9 ms (max 4007.5)** | 13.0 ms (max 51.6) |

"fsync load" means a background loop that writes and fsyncs 256 MiB files
on the same filesystem as the test DB (`scripts/io-contention.sh`).

Conclusion: the step that dominates is the 5 counted failures. Each one is
a write transaction (failed_attempts + 1, then the lock), and SQLite commits
it with an fsync on the temp DB file (rollback journal, `synchronous=FULL`).
Commits are about 83% of the test's time at rest. Under disk-commit
pressure they are the only part that grows: up to 4.0 s locally. With
fsync off, the same steps stay at 13 ms under the same load. The requests
that do not write (locked change, locked unlock) do not slow down at all.
The test is therefore I/O-bound, not CPU-bound. This matches the failing CI
attempt, where every write-heavy test in the file was slow at the same
moment.

## AC2 — the change

There are no KDF parameters to reduce, because the test runs no KDF. So
the card's second option applies: an explicit timeout on this one test,
`LOCKOUT_CHAIN_TIMEOUT_MS = 15_000`, with the measurement written in the
code comment.

- Worst observations: 5327 ms (the CI failure) and 4008 ms (local, under
  fsync load). 15 s is about 2.8 times the worst observation.
- The global `testTimeout` is unchanged. Check T2 below shows that a
  neighbouring test still times out at 5000 ms.
- The lockout assertions are byte-for-byte unchanged. The only edits are
  the constant plus its comment, and `}, LOCKOUT_CHAIN_TIMEOUT_MS);` at the
  end of the test.

A test-DB `PRAGMA synchronous=OFF` would remove the cause for every
write-heavy suite. It is not one of the card's options, though, and it
changes a shared helper, so it is proposed to architect as a follow-up and
not applied here.

## AC3 — proof

- `data/summary-fixed-20.txt`: **20 consecutive runs, 0 failures**. The
  lockout test took median 213.4 ms and max 287.5 ms. The host was noisier
  than during the baseline: CI logs were downloading at the same time.
- `data/summary-fixed-io-20.txt`: **20 more consecutive runs under fsync
  load, 0 failures**. Median 162.0 ms, max 748.5 ms.
- `mutants-output.txt`, produced by the `mutants.sh` script in this folder:
  - M1: lock never written (`lockedUntil = null`) → **RED** ("expected null
    not to be null").
  - M2: lock never honoured (the `locked_until > now` check is skipped) →
    **RED** ("expected 200 to be 401").
  - T1: a 6 s sleep at the start of the lockout test → **passes**, which
    shows the 15 s budget is the one in effect.
  - T2: a 6 s sleep at the start of the next test → **"Test timed out in
    5000ms"**, which shows the global budget is unchanged.
  - Each case is restored and checked with `cmp`. `git status -- src` is
    clean.

## Reproduce

```bash
cd apps/services/api
bash ../../../tests/evidence/t_d1de2712/scripts/measure.sh 20 "$TMPDIR/runs"
npx tsx ../../../tests/evidence/t_d1de2712/scripts/summarize.ts "$TMPDIR/runs"
bash ../../../tests/evidence/t_d1de2712/mutants.sh "$TMPDIR/mutants.txt"
```

The scripts use the absolute workspace path of the run that produced
them. Edit `API=` / `cd` in them for another clone. To run the probe, copy
`scripts/lock-timing-probe.test.ts.txt` to `apps/services/api/tests/auth/`
as a `.test.ts` file, run it, then delete it.
