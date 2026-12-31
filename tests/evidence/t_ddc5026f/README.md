# t_ddc5026f — root web integration DBs open through `openTestSqlite` (synchronous=OFF, tests only)

Follow-up of t_25ca2862 (PR #257), under the architect decision on t_16a926da:
throwaway test SQLite DBs may run with `PRAGMA synchronous = OFF`. This is
allowed in tests only and forbidden in `src/`. The api suites moved to
`apps/services/api/tests/helpers/test-sqlite.ts::openTestSqlite(path)` in
t_25ca2862. The root web integration suite (`tests/integration/web/`, the
second half of CI's `pnpm test:integration`) was outside backend scope, so
it was left alone.

Host: the shared 4-vCPU Ubuntu VM (ext4), Node 22, vitest 3.2.7 from the
lockfile. Other agents could run at the same time; each run records the
1-minute load average. Base: master `106d35b`.

## AC1 — the change

- The 7 files below opened their temp DB twice: once for the migration setup
  connection, once for the live connection. Each time they used a raw
  `new Database(dbPath)` followed by `PRAGMA foreign_keys = ON`. Both
  connections in each file now open through `openTestSqlite(dbPath)`, imported
  from `apps/services/api/tests/helpers/test-sqlite.ts`. The helper sets the
  same `foreign_keys = ON` plus `synchronous = OFF`. That is 14 sites.
  - `auth-flow.integration.test.tsx`
  - `pm-v1-change-password-bound.integration.test.tsx`
  - `pm-v1-change-password.integration.test.tsx`
  - `pm-v1-register-unlock.integration.test.tsx`
  - `rate-limit.integration.test.tsx`
  - `resource-form.integration.test.tsx`
  - `token-refresh.integration.test.ts`
- The edit was made by a one-off codemod
  (`scripts/codemod-open-test-sqlite.cjs`). It fails unless each file ends up
  with exactly 2 converted sites and no raw `new Database(`. Nothing else in
  these files used `Database`, so their `import Database from 'better-sqlite3'`
  was replaced by the helper import.
- New guard: `tests/integration/web/test-db-pragmas.test.ts` (3 tests). It
  runs in the same lane. The api guard
  (`apps/services/api/tests/test-db-pragmas.test.ts`) only scans
  `apps/services/api/tests/`, so without this guard the web suite could slip
  back unnoticed. It checks that:
  - the scan really walks the suite: at least 7 files call
    `setTestDbOverride(`;
  - no file opens a file DB with a raw `new Database(` (`:memory:` is
    allowed);
  - every file that installs a test DB calls `openTestSqlite(` at least twice
    (setup + live).
  The helper's runtime behaviour (`synchronous` = 0, `foreign_keys` = 1) and
  the production guard (nothing under `src/` sets it OFF) stay in the api
  guard. That guard is unchanged.

## AC2 — no change in `src/`

`git diff origin/master --stat -- '*/src/*'` is empty. The diff touches only
`tests/integration/web/` and this evidence folder.

## AC3 — `pnpm test:integration:web` green 3 times in a row (`data/`)

The `scripts/web-runs.sh` script runs `pnpm test:integration:web` N times and
appends one line per run to `data/runs.tsv`. The 9 per-run logs are in
`data/raw-logs.tar.gz`, because the repo `.gitignore` excludes `*.log`.
`scripts/summarize.cjs` reads the extracted logs and produces
`data/summary.txt`.

| Series | Runs | Failed | Tests per run | Suite wall-clock, median (min–max) |
| --- | --- | --- | --- | --- |
| **this branch, at rest, 3 in a row** | 3 | **0** | 38 / 38 | 28.2 s (28.2–28.8) |
| this branch, fsync load | 3 | 0 | 38 / 38 | 35.1 s (33.5–42.4) |
| master `106d35b`, fsync load | 3 | 0 | 35 / 35 | 39.3 s (36.8–43.5) |

There are 38 tests: the 35 existing ones plus the 3 new guard tests.

The two fsync-load series ran **interleaved** (branch, master, branch, …;
`scripts/ab-load.sh`), so drift in host load hit both alike. "fsync load"
uses the same method as t_25ca2862: a background loop that writes and
fsyncs 256 MiB files on the same filesystem as the test DBs. Master ran from
a separate `git worktree` outside this checkout, with its own offline
`pnpm install`.

Per-file medians under fsync load, branch vs master (`data/summary.txt`):

| File | branch | master |
| --- | --- | --- |
| token-refresh (no KDF, DB-bound) | **402 ms** | 1064 ms |
| auth-flow | 6222 ms | 8066 ms |
| pm-v1-register-unlock | 9957 ms | 12514 ms |
| resource-form | 9519 ms | 10813 ms |
| pm-v1-change-password | 17422 ms | 18686 ms |
| pm-v1-change-password-bound | 22529 ms | 22835 ms |
| rate-limit | 9211 ms | 8053 ms |

How to read this: as the card says, this is consistency and hardening, not a
live flake. Master was 3/3 green under load here, as in t_25ca2862 (5/5).
The clearest signal is `token-refresh`. It has no Argon2 in the loop, so its
time is mostly DB commits: 2.6× faster. The other files are dominated by
client Argon2id (CPU), so their differences fall within load noise. One
example is `rate-limit`, which is slower on the branch. That file makes few
writes.

An earlier attempt at the master series used a worktree nested *inside* this
checkout. Vitest then resolved `setupFiles` against the outer repo, so all 7
master suites failed with "Cannot find module" and 0 tests ran. Those runs
measured nothing. They were discarded together with the branch runs
interleaved with them, and the whole load series was re-run. They are not in
`data/`.

## Mutants (`mutants-output.txt`, from `scripts/mutants.cjs`)

Each mutant edits one converted file, runs only the guard file, then restores
the file.

| Id | Mutation | Expected | Result |
| --- | --- | --- | --- |
| G1 | `token-refresh`: live connection opened as `new (require('better-sqlite3'))(dbPath)`, which the raw-open regex does not match | guard RED | **RED**: "every file … setup and live connections with openTestSqlite()" (1 failed / 2 passed) |
| G2 | `auth-flow`: migration setup connection back to `new Database(dbPath)` | guard RED | **RED**: the raw-open scan and the count test (2 failed / 1 passed) |

## Other checks

- `node scripts/qa/scan-test-data.mjs`: 18 findings on both master and the
  branch, so no new finding. The branch scans one more file (the guard).
- No typecheck or lint lane covers `tests/integration/web/` (no root
  tsconfig, and the eslint configs are per package). I did not run an ad-hoc
  typecheck on these files.
