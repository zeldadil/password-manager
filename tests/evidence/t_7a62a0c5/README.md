# t_7a62a0c5 — specs that kill QA's surviving mutants Q1, Q2, Q4, Q5 (follow-up of t_41f1c1ec / PR #288)

Base: `origin/master` fbb7f85 (PR #288 merged as 1d5c667). Test-only change: no file under `src/` is modified.
Q5 did not need a code change, because the shipped `restore.ts` already hashes the bytes it copies from its single
descriptor.

## New spec file

`apps/services/api/tests/ops-backup-restore-pins.test.ts` has 8 specs, each named after the mutant it kills:

| Spec | What the attacker / fault does | Expected |
|---|---|---|
| `Q5: a genuine archive renamed over the forged one right AFTER the open …` | A pass-through `node:fs` mock: right after `openSync(archive, O_NOFOLLOW…)` returns, it renames the GENUINE archive over the path, which held the FORGED one at open time. `expectSha256` = the genuine SHA-256. | `runRestore` rejects with `SHA-256 mismatch`, no `pm.db`, no temp file, no step log. The Q5 mutant resolves instead and installs the forged DB (transcript below: "promise resolved … instead of rejecting"). |
| `Q5 (reverse swap) …` | Forged archive renamed over the genuine one right after the open. | The forged DB is never installed. Also killed by B1a and R12b. |
| `Q4: a FIFO named like an archive is refused …` | `mkfifo <backups>/pm-backup-…db.age`, then the CLI runs as a child under a 15 s SIGKILL timeout, so a blocking open cannot freeze the worker. | exit 1, `archive … is not a regular file`, in about 150 ms (run below). |
| `Q1: an archive altered on disk right after the rename …` | A `renameSync` hook flips the last byte of the final `.db.age`. The age header stays intact and the `.sha256` still holds the hash of age's output, so only the `reread !== sha256` conjunct can see the change. | `runBackup` rejects with `verification of … failed after writing: archive kept, nothing pruned`. No retention log, both old archives and their `.sha256` kept, the new archive kept, the clear snapshot removed. No SHA-256 is returned (the CLI prints it only after `runBackup` resolves). |
| `Q2: a .sha256 replaced right after it was written …` | A `writeFileSync` hook rewrites `<archive>.sha256` with another hash. The archive itself is age's output, untouched. | Same as Q1. |
| `Q6: the private copy is created mode 0600 whatever the process umask …` (optional item) | An `openSync` hook fstat's the private `.pm-restore-*.db.age` right after it is created, with umask forced to 022. | mode 0600, opened with `O_CREAT\|O_EXCL`. |
| 2 × `control` | In-process restore of the genuine archive, and in-process backup with retention. | Both succeed. They prove the harness works unmodified. |

## Mutation runs (same anchors and replacements as QA's qa-mutants.py, all `tests/ops-*.test.ts` specs)

- `ops-mutants.py`: the script. Its argument is the api dir, so the same script runs on master and on the branch.
- `mutants-master-baseline.txt`: on a worktree of `origin/master` fbb7f85 (no new spec), Q1, Q2, Q4, Q5, Q6 and Q7 all
  SURVIVE (control 51/51). This reproduces QA's round-2 result.
- `mutants-branch.txt`: on this branch, control 59/59. **Q1, Q2, Q4, Q5 and Q6 are KILLED, each by the spec named after
  it.** Every earlier mutant (B1a, B1b, R4, R12a, R12b, K1, R1, R3, R11, Q3) is still KILLED. `src clean` at the end.
- Still surviving, and accepted as near-equivalent, as the card allows:
  - **Q7** (`.partial` opened `w`/0644 instead of `wx`/0600): `chmodSync(partial, 0o600)` follows, `removeIfExists`
    runs right before, and the CLI runs under umask 077. The file is created through `createWriteStream` (async
    `fs.open`), which the sync hooks do not see. Pinning it would mean mocking `createWriteStream` internals.
  - **K1b** (sealed copy not removed right after decrypt): on the success path the `finally` still removes it. QA
    already classed it as equivalent.
- `pins-spec-run.txt`: per-spec durations of the new file (verbose reporter).
- `api-full-summary.txt`: the full api suite, 58 files / 1410 tests passed.

Manual check of the Q5 mutant's failure reason (not in the script output): with the mutant applied, the Q5 spec fails
with `promise resolved "{ schemaTag: …, movedAside: [], purged: … }" instead of rejecting`. In other words, the mutant
completes the restore from the forged private copy.

Synthetic data only: fake `age` (header + gzip), `@example.test` users, random bytes.
