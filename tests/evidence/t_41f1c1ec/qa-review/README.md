# QA review — t_41f1c1ec, PR #288 (round 1)

Reviewer: qa. This is the review-lane verdict on the implementation card. It is not the §-by-§ verification of
`t_148caf70`.

- Reviewed: PR head `c896ad2290700f0b4da3150f6c57990b7d335819`, merged with no conflict onto `origin/master`
  `9aebda21ba4c4cc3b28f6a84b468d314a511031b` (merge-base `cc32c90`). Local merge commit `ca380a9`.
- Toolchain: node v22.23.4 (the CI major), pnpm 9.12.0, `pnpm install --frozen-lockfile`.
- Backup image for the probes: built from that merge, `docker build --target backup -t pm-qa-rv288-backup:probe`
  (a QA-only tag, so the live `:local` images are untouched). age 1.1.1.

## Handoff claims re-checked

| Claim | Result |
|---|---|
| api suite 56 files / 1375 tests green | reproduced on master+PR: `Test Files 56 passed`, `Tests 1375 passed` |
| ops specs | 3 files, 44 tests passed; `tsc --noEmit` clean |
| CI drill 0 failures, 55 checks (run 53200726040, job docker-images 164747101483) | job log read through the API (sha256 `cfb220ce0e0e4caad8d3873e39917450c8f8a20fd1a434b3a7bab1f579caf314`): 55 PASS lines in the drill section, 0 FAIL, `== result: 0 failure(s)` |
| ops specs run in CI | yes, in both `unit` and `integration` (`✓ tests/ops-*.test.ts` in both job logs) |
| no secret in output/logs | a separate probe passed 5 kinds of wrong identity file (a `.env`-shaped file, a bare secret, a private key with a typo, a lower-cased key, a public-key file). age's relayed stderr echoed none of their content: `identity-leak-out.txt` |

## Blocking finding B1: the restore's SHA-256 check and the decrypt read the archive twice (TOCTOU)

`src/ops/restore.ts` hashes `join(backupDir, archive)` with `sha256File()`, a stream that opens and closes the path. Then
it spawns `age --decrypt … <same path>`, and age opens the path **again**. The bytes that age decrypts are never the
bytes that were hashed. ADR-015 §3 exists for one attacker: someone who can write `PM_BACKUP_DIR` (a NAS share, a
synced folder) and knows the recipient public key. That attacker can swap the file between the two opens. The forged
archive then passes `--expect-sha256` and is restored.

Probe `toctou.sh`, run by `run.sh`, uses real age and the PR's `backup-cli.ts`. It runs in the backup image as a
non-root uid with no network. It shows this:

- control 1: the genuine archive with no attacker is restored as `GENUINE`;
- control 2: the forged archive in place with no race is refused (`SHA-256 mismatch`);
- race: the attacker flips `a.db.age` between the genuine and the forged file with atomic renames. Over 20 restores
  run with the genuine SHA-256: **5 restored the FORGED database**, 7 restored the genuine one, and 8 were refused.

This breaks AC2 ("refuse une archive altérée") and the ADR-015 §3 origin control. The fix needs the verified bytes
to be exactly the decrypted bytes. Two ways to get that: copy the archive once into a private 0600 file on the data
volume (which the `PM_BACKUP_DIR` attacker cannot write), then hash and decrypt that copy; or open one fd, hash it,
and decrypt from the same fd. The fix also needs a regression spec that swaps the archive in the backup dir after the
hash has been taken. The fake age can do the swap when it starts. The spec must fail on the current code.

## Required spec gaps (mutants that survive, see `qa-mutants.txt`)

These are reviewer mutants on behaviours that the handoff's 14 unit mutants and 5 Docker mutants did not target.
Each one was run against the 3 ops spec files. The control was 44/44, and `src` is clean at the end.

- **R1 SURVIVED.** `backup.ts`: the post-write verification was removed (`if (reread !== sha256 || …)` → `if (false)`).
  The claim "retention only after the new archive is verified" (ADR §4) has no test.
- **R3 SURVIVED.** `sqlite-file.ts` `checkDatabase`: the `integrity_check` result is ignored. ADR §1 and §5 step 3
  require it. Today the "corrupted database" test fails somewhere else, so a real `integrity_check` finding is never
  exercised.

## Non-blocking (recommended)

- **R4 SURVIVED.** The restore decrypts into `PM_BACKUP_DIR` instead of the data volume (ADR §5 step 2 forbids it).
- **R11 SURVIVED.** A backup dir that cannot be restricted to 0700 is accepted.
- **R12 SURVIVED.** A non-regular archive, such as a symlink, is accepted. The SHA-256 check still applies.
- `pm-backup.sh` `api_running()` fails open. `compose ps … 2>/dev/null || true` reads any `docker compose ps` error as
  "not running". It also checks only the states `running` and `restarting`, so a `paused` api would be restored
  under: on unpause it keeps serving the moved-aside inode.
- `docker-images`, the job that runs the drill, is still not a required check (ADR-012 §7). Architect's decision.
