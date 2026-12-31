# t_25ca2862 — throwaway test DBs run with `PRAGMA synchronous = OFF` (tests only)

This card implements the architect decision on t_16a926da. That decision
accepts `synchronous=OFF` for throwaway test SQLite DBs only, forbids it in
`src/`, and requires a guard test. The cause it removes was measured in
t_d1de2712 (`tests/evidence/t_d1de2712/README.md`): each write commit on a
temp test DB waited on an fsync (rollback journal, `synchronous=FULL`), so
KDF-free, write-heavy tests stalled for seconds under disk load and crossed
the 5 s timeout.

Host: the shared 4-vCPU Ubuntu VM (ext4), Node 22, vitest from the lockfile.
Other agents were running at the same time, so the 1-minute load average
was 9–19 during every series; each run records it. Base: master `fd9ccb9`.

## AC1 — the change (tests only, nothing in `src/`)

- New `apps/services/api/tests/helpers/test-sqlite.ts`: `openTestSqlite(path)`
  opens a temp-file DB with `foreign_keys = ON` (as before) plus
  `synchronous = OFF`. The pragma is per connection and is not stored in
  the file, so every connection has to set it.
- `tests/helpers/test-server.ts` (`createTestServer`): both the migration
  setup connection and the live connection now open through
  `openTestSqlite`.
- The other api suites that build their own temp-file DB used the same
  inline pattern for their migration setup and live connections. That is
  14 files and 28 sites, moved to `openTestSqlite` with a one-off codemod
  (the codemod-open-test-sqlite script in `scripts/`). `:memory:` DBs never
  fsync, so the migration suites that use them are unchanged. One of the
  converted files, `permissions.test.ts`, is the one that flaked on master
  in the at-rest series below.
- `git diff origin/master -- apps/services/api/src` is empty.
- Guard test, `apps/services/api/tests/test-db-pragmas.test.ts` (6 tests):
  - `openTestSqlite()` returns a connection with `synchronous` = 0 and
    `foreign_keys` = 1.
  - `createTestServer()` opens exactly 2 connections, migration setup and
    live, and both are OFF. This uses a pass-through spy, because the setup
    connection is already closed when the test could look at it. The live
    connection sees the migrated schema.
  - No api test opens a temp-file DB with a raw `new Database(` outside the
    helper. `:memory:` is allowed.
  - **Production guard**: no file under `src/` sets `synchronous` to OFF or
    0. The scan really walks `src/`: it checks that there are more than 10
    files and that `src/db.ts` is among them. The pattern is pinned against
    5 spellings of the forbidden setting and 4 lines it must not flag,
    including the existing "synchronous transaction" comments in `src/`.
    At runtime, the production `createDb()` connection is not OFF.

## AC2 — before/after measurement (`data/`)

The whole api suite (`vitest run` in `apps/services/api`, the command CI's
`pnpm test:integration` runs there) ran **interleaved**: master checkout,
then this branch, then master again, and so on (the ab-runs script in
`scripts/`). Interleaving makes host-load drift hit both series alike.
"fsync load" means a background loop that writes and fsyncs 256 MiB files on
the same filesystem as the test DBs, the same method as t_d1de2712. The
lockout test is "5 wrong change attempts lock the account" in
`tests/auth/change-password.test.ts`.

| Series (3 runs each) | Suite wall-clock, median (min–max) | Failed runs | Lockout test, median / max |
| --- | --- | --- | --- |
| at rest — master | 117.1 s (95.8–151.4) | **1 / 3** | 109.5 / 289.0 ms |
| at rest — this branch | **83.1 s** (76.3–90.3) | 0 / 3 | **24.4 / 29.1 ms** |
| fsync load — master | 157.3 s (145.5–234.6) | **1 / 3** | 240.3 / **1172.4 ms** |
| fsync load — this branch | **83.4 s** (83.2–86.1) | 0 / 3 | **20.5 / 33.4 ms** |

Sources: `data/ab-rest.*`, `data/ab-fsync-load.*`. Each `*.summary.txt`
lists the per-run values, the slowest files and the slowest tests.

The master failures were all "Test timed out in 5000ms" on KDF-free,
write-heavy tests. This is the flake class from t_d1de2712, in other files:

- At rest, run 3: `permissions.test.ts` › "is idempotent — applying the
  same mask twice…". The file took 12.5 s that run.
- Under load, run 1: `tags.test.ts` › "lists only the caller's own tags",
  and `auth/unlock.test.ts` › "victim first: unlock(victim email, squatter
  proof) → 401…". The suite took 234.6 s that run.

With the branch, the suite time no longer depends on disk load: 83 s at
rest and 83 s under load. What remains is CPU: Argon2id, and the
spawned-entry-point tests.

**The t_d1de2712 per-test timeout is removed.** Under fsync load the
lockout test now takes 33 ms at most, so `LOCKOUT_CHAIN_TIMEOUT_MS = 15_000`
is deleted and the test is back on the global 5 s budget. Its comment now
points here. Note that the AC2 "after" series still ran with the 15 s
budget in place; it had no effect, because the test never got near 5 s. The
AC3 series below runs without it.

## AC3 — 5 consecutive green runs under fsync load (`data/ac3-5x-fsync-load.*`)

These runs use the final code, with the per-test timeout removed:

- whole api suite **5 / 5 green**, 1285 tests per run, 0 not passed;
- wall-clock 94.1 / 104.4 / 109.2 / 92.8 / 96.9 s, with the load average
  rising from 9.5 to 18.9 during the series;
- lockout test median 24.4 ms, max 36.7 ms.

CI's integration job also runs the root web integration suite
(`pnpm test:integration:web`, `tests/integration/web/`). This branch does
not change it: it opens its own DBs, and those files are outside the
backend scope. Under the same fsync load it was **5 / 5 green** (35 / 35
tests each run); see `data/web-5x-fsync-load.runs.tsv` (the web-runs script
in `scripts/`).

## Mutants (`mutants-output.txt`, from the mutants script in this folder)

| Id | Mutation | Expected | Result |
| --- | --- | --- | --- |
| G1 | `src/db.ts` `createDb()` adds `PRAGMA synchronous = OFF` | guard RED | **RED**: static scan and runtime check both fail |
| G2 | `openTestSqlite()` drops the pragma | guard RED | **RED**: helper test and createTestServer test (sync = 2) |
| G3 | `createTestServer` opens the migration setup connection without the helper | guard RED | **RED**: 1 connection recorded instead of 2 |
| M1 | lock never written (t_d1de2712 mutant) | lockout test RED | **RED** ("expected null not to be null") |
| M2 | lock never honoured (t_d1de2712 mutant) | lockout test RED | **RED** ("expected 200 to be 401") |
| T2 | 6 s sleep in the lockout test | times out at 5000 ms | **"Test timed out in 5000ms"**, so the per-test 15 s budget is gone |

Each case is restored and checked with `cmp`. At the end, `git status` on
`src`, `tests/helpers` and the change-password file is clean.

## Other checks

- `pnpm typecheck` (api): clean.
- `scan-test-data`: 18 findings, and the finding list is identical to
  master.
- `gitleaks detect --log-opts=origin/master..HEAD`: no leaks.

## Reproduce

```bash
git worktree add "$TMPDIR/m" origin/master && (cd "$TMPDIR/m" && pnpm install --frozen-lockfile)
BEFORE_REPO="$TMPDIR/m" LOAD=1 bash tests/evidence/t_25ca2862/scripts/ab-runs.sh 3 "$TMPDIR/ab"
(cd apps/services/api && npx tsx ../../../tests/evidence/t_25ca2862/scripts/summarize-suite.ts "$TMPDIR/ab" before)
SERIES=after LOAD=1 bash tests/evidence/t_25ca2862/scripts/ab-runs.sh 5 "$TMPDIR/ac3"
bash tests/evidence/t_25ca2862/mutants.sh "$TMPDIR/mutants.txt"
```

The scripts resolve paths relative to their own location, so they work in
any clone. Output directories must be absolute paths. The raw vitest JSON
reports and logs of every series (54 files) are in
`data/raw-vitest-reports.tar.gz`: about 0.9 MB compressed, about 6 MB
unpacked.
