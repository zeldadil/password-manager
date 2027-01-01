# Evidence — t_41f1c1ec round 2: fixes for QA review round 1 (PR #288)

QA round 1 (comment on the card, attachments `qa-review-round1-README.md` and `qa-review-round1-toctou-out.txt`)
failed the PR on B1 and asked for specs on R1 and R3. This round also fixes the non-blocking R4, R11, R12 and the
`api_running()` fail-open. Synthetic material only: fake age in the specs, throw-away age keys and secrets in the
drill and the probe.

## What changed

| Finding | Fix | Where |
|---|---|---|
| **B1** (blocking) restore hashed the archive path, then age reopened the path: an attacker who can write `PM_BACKUP_DIR` could swap the file in between | The archive is opened **once** (`O_NOFOLLOW`, `O_NONBLOCK`), `fstat` on that fd must say regular file, and it is copied from that fd into a private `0600` file on the **data volume** (`O_EXCL`) while it is hashed. The SHA-256 is checked on those bytes, and age decrypts that private copy. Nothing after step 1 reads `PM_BACKUP_DIR`. The copy is deleted right after decryption and in every `finally` | `apps/services/api/src/ops/restore.ts` `copyArchivePrivately`, `runRestore` |
| Same class, backup side (found while fixing B1) | The printed/recorded SHA-256 was computed by re-reading `.partial` in the backup dir. age now writes to stdout, and this process writes the file (exclusive create, 0600) and hashes the bytes on the way. The post-write re-read stays as a corruption check | `src/ops/backup.ts` `ageEncrypt` |
| R1 post-write verification untested | spec: age exits 0 but writes a non-age file → exit 1, "archive kept, nothing pruned", no SHA-256 printed, both old archives and their `.sha256` still there with `KEEP_DAILY=1` | `tests/ops-backup-restore.test.ts` |
| R3 `integrity_check` result untested | spec helper `corruptIntegrity`: a NOT NULL constraint written into the schema after a NULL row was stored. The DB opens, passes `foreign_key_check`, and fails `integrity_check`, and it still fails after `VACUUM INTO` (checked), so the backup's check on the snapshot really sees it. Specs for the backup (no archive, exit 1) and the restore (refused before step 3, data dir untouched) | same file |
| R4 decrypt location untested | spy spec: the fake age records its input path and both directory listings while it runs. The input is `<data>/.pm-restore-*.db.age`, the backup dir holds only the archive and its `.sha256`, and the clear output is on the data volume | same file |
| R11 dir not restrictable to 0700 accepted | `assertPrivateDir` exported; spec mocks `chmodSync` → EPERM for that dir and expects the refusal (no real root-owned dir is ever chmod'ed by the test) | same file |
| R12 non-regular archive | symlink → `ELOOP` refusal; directory → `fstat` refusal; both with the right SHA-256 | same file |
| `api_running()` fail-open | `compose ps --all --format '{{.State}}' api`: a failing `ps` refuses ("cannot check…"); any state but `exited`/`created`/`dead` refuses and is named (running, restarting, **paused**) | `deploy/backup/pm-backup.sh` |
| | drill: a restore with `api` paused is refused; with a `docker` shim that fails, the restore is refused with the fail-closed message | `deploy/smoke/backup-restore-drill.sh` |

## Runs (this directory)

- `red-on-previous-code.txt` (script `red-on-previous-code.sh`): the new specs run against `src/ops` of `c896ad2` (the
  head QA reviewed). **B1** and **R4/B1** fail there (3 failed / 48 passed). The third failure, R11, fails only
  because `assertPrivateDir` was not exported yet. The R1, R3 and R12 specs pass on the old code: the behaviour was
  there, only untested (see the mutants). After restoring the fixed `src`: 51/51.
- `round2-mutants.txt` (script `round2-mutants.sh`): 9 mutants on the fixed code, all **KILLED**: B1a (decrypt
  the backup-dir path again), B1b (private copy in the backup dir), R1, R3, R4, R11, R12a (directory accepted),
  R12b (`O_NOFOLLOW` dropped), K1 (private copy left on the volume). `src restored (diff clean)`.
- `unit-mutants-rerun.txt`: the 14 round-1 unit mutants on the fixed code, all still **KILLED**.
- `toctou-rerun-out.txt`, `toctou-rerun-n100-out.txt`: QA's own probe (`qa-toctou-probe.sh`, copied unchanged from
  QA's branch `qa/evidence-pr288-review`, commit 4e1f1a8), run by `toctou-rerun.sh` in the backup image built from
  this branch (real age 1.1.1, non-root, no network). Controls as in QA's run (genuine → restored, forged with no
  race → refused). Race: **0/20 and 0/100 restored the forged database**. Every run either restored the genuine one
  or was refused with a SHA-256 mismatch. QA's run on `c896ad2` gave 5/20 forged.
- `drill-control.txt` (script `drill-run.sh`: `git archive` export of commit `eeaf16f`, network 172.31.251.x, own
  image tags, port 18443, images rebuilt): the full ADR-015 drill with the new checks. Result: **57 PASS,
  `== result: 0 failure(s)`**. The new checks are "restore refused while api is paused" and "restore refused when
  docker compose ps fails". The `[restore] 1/7` lines show the private-copy step.
- `drill-old-wrapper.txt`: the same drill, same commit, with `deploy/backup/pm-backup.sh` replaced by the `c896ad2`
  version (`OLD_WRAPPER=1`). Both new checks **FAIL** there, as they should. With the api paused, the old wrapper let
  the restore container start; it stopped only because the probe archive `x.db.age` does not exist. The run has one
  more FAIL, which is unrelated: "api did not start (second pending migration)". In that §8 section, `up --wait`
  timed out on the **web** container's health check while api was already `healthy`. That section is unchanged by
  this round and passed in `drill-control.txt`.
- apps/services/api: `pnpm typecheck` clean; `npx vitest run`: 56 files, **1382 tests** green (1375 in round 1 + 7
  new specs).

## Not covered by an automated test

- The backup-side change (hash age's output in-process) has no spec that swaps `.partial` in the window: the window
  is inside one Node process, and a test would have to race it. The property is structural: the value printed is
  `hash.digest()` of the bytes piped from age, never a re-read of a path.
