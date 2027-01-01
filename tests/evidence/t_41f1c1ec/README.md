# Evidence — t_41f1c1ec: encrypted backup and restore of the Docker stack (ADR-015)

All runs below used throw-away synthetic material only: synthetic secrets in a
temporary `.env`, a throw-away age key pair generated inside the backup image,
and a random synthetic account. The scripts delete all of it on exit. The
SHA-256 values printed in the drill output belong to synthetic encrypted
archives that no longer exist.

## What was built

| ADR-015 | Where |
|---|---|
| §1 hot consistent snapshot (`VACUUM INTO`, read-only source), `integrity_check` + `foreign_key_check`, clear copy only on the data volume (0600), deleted in every case | `apps/services/api/src/ops/sqlite-file.ts`, `src/ops/backup.ts` |
| §2 `age` (Debian package `1.1.1-1+b3`, age 1.1.1), recipient public keys from `.env`, private key offline, `umask 077` + explicit `chmod 0600` | `apps/services/api/Dockerfile` stage `backup`, service `backup` in `compose.yaml` (profile `backup`, `network_mode: none`) |
| §3 name `pm-backup-<UTC>-<schema tag>.db.age`, `.sha256` next to it, SHA-256 printed, `--expect-sha256` required at restore | `src/ops/archive.ts`, `src/ops/backup-cli.ts` |
| §4 `PM_BACKUP_DIR` 0700, retention 7 daily + 4 weekly (configurable), pruning only after the new archive is verified, only names that match the scheme | `src/ops/archive.ts` `selectArchivesToPrune`, `src/ops/backup.ts` |
| §5 restore steps 1–7 (SHA-256, decrypt to the volume, checks, schema, api stopped, move aside with `-journal/-wal/-shm`, put in place) | `src/ops/restore.ts`, `deploy/backup/pm-backup.sh` (api-running refusal, identity on stdin) |
| §6 every `sessions` / `refresh_tokens` row deleted in one transaction on the verified copy, before it is put in place; restore notice | `src/ops/sqlite-file.ts` `purgeSessions`, `src/ops/restore.ts` |
| §7 database newer than the build refused by the migration runner and by the restore | `src/ops/schema-version.ts`, `src/migrate.ts` |
| §8 pre-migration snapshot by the start command (`--pre-migration-snapshot`), at most 1, 0600, disk-space check, 7-day expiry by the start command and by the backup job | `src/ops/pre-migration.ts`, `src/migrate.ts`, `apps/services/api/docker-start.sh` |
| §10 automated full cycle + refusals, in CI | `deploy/smoke/backup-restore-drill.sh`, client `deploy/smoke/backup-drill-client.mts`, CI job `docker-images` |

Not built: the optional inclusion of Caddy's CA (`caddy_data`, §1 "an option includes it"). The default, which is
"not backed up", is what ships. Follow-up card `t_d25c3026` (architect to decide the format, then backend builds it).

## Runs

- `drill-control.txt`: the full drill on the final branch commit, on a `git archive` export patched so it does not
  collide with the operator stack on the host (network 172.31.251.x, image tags `pm-t41-*`, port 18443). It ends with
  `== result: 0 failure(s)`.
- `smoke-control.txt`: the existing ADR-012 smoke test (`deploy/smoke/compose-smoke.sh`) on the same images. It ends
  with `== result: 0 failure(s)` (check 1c: no new file appears in `/data` on a first start).
- The unit-mutants script in this directory, and its output `unit-mutants.txt`: 14 source mutants, each one run
  against the three `tests/ops-*.test.ts` files. All 14 are KILLED, and `src/` is restored (clean diff).
- The drill-mutants script in this directory, and its output `drill-mutants-summary.txt`: 5 mutants, each on a fresh
  export with the images rebuilt. All 5 are KILLED, and the FAIL lines are listed:
  - D1: the restore keeps the sessions. Caught: the old refresh token gets 200, expected 401.
  - D2: the start command takes no pre-migration snapshot.
  - D3: restore is allowed while `api` runs.
  - D4: the API starts on a newer schema.
  - D5: the restore ignores `--expect-sha256`.
- Which commit each run used: `drill-control.txt` ran on the pushed commit. The Docker mutants and
  `smoke-control.txt` ran on an earlier WIP commit of this branch. Only three things changed after that commit:
  1. the drill client destructures its refresh-token fields (for gitleaks);
  2. the drill prints diagnostics when `compose up --wait` fails;
  3. the drill checks the API restart by polling the container's health status.

  None of these changes touches a mutated line or a file that the smoke test uses.
- Flake seen once: before change 3, one local drill run failed a single check, "api did not come back after restart"
  (`compose up -d --wait` right after `compose restart api`). That run did not keep the compose output. Its next
  check passed: the restarted API had deleted the expired snapshot. Three later runs were green, then the check was
  changed to poll the container's health status, and the final control run (`drill-control.txt`) is green.

## Other checks

- `apps/services/api`: `pnpm typecheck` clean; `npx vitest run` 56 files, 1375 tests, all green (master: 53 files; the 3 new ones are `tests/ops-*.test.ts`).
- `node scripts/qa/scan-test-data.mjs`: PASS, 0 findings (1 waiver, the same as master).
- `gitleaks detect --no-git` on `apps/services/api/src/ops`, `deploy/` and the new test files: no leaks. The branch
  range result is in the PR.
