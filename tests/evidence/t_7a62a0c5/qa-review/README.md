# QA review of PR #294 (t_7a62a0c5), round 1

Reviewer: qa. Reviewed head `43973968c54f922b681914c0875d162314ef1160`, merged onto `origin/master`
`201a45f81f8559f9cf8516a11fd0e57f3817922c` in a fresh clone (merge `4d7d524`, clean). Test-only PR: no file under
`src/` changes (checked with `git diff --name-only`).

## Verdict: pass

Each of Q1, Q2, Q4 and Q5 is killed by the spec named after it, the control stays green, and the implementer's
mutant transcript is committed. QA re-ran everything with its own harness (`qa-mutants-294.py`, written independently,
not the implementer's `ops-mutants.py`).

## Mutation results (QA harness, all `tests/ops-*.test.ts`)

`mutants-merged.txt` + `mutants-q5e.txt` (PR merged on master, control 59/59):

| Mutant | Result | Killing spec |
|---|---|---|
| Q1 drop `reread !== sha256` | KILLED | `Q1:` only |
| Q2 drop `recorded !== sha256` | KILLED | `Q2:` only |
| Q3 drop header conjunct (regression check) | KILLED | pre-existing `R1:` |
| Q4 drop `O_NONBLOCK` | KILLED | `Q4:` only, no timeout noise |
| Q5 copy, then `sha256File(archivePath)` (card wording) | KILLED | `Q5:` only |
| Q5d same split inside `copyArchivePrivately` (`readFileSync(source)` after the copy) | KILLED | `Q5:` |
| Q5e hash-first split: a first safe copy gives the hash, a second copy re-opened from the path is decrypted | KILLED | `Q5 (reverse swap)` |
| Q5b hash the path with `sha256File` first, then copy | KILLED, not by a Q5 spec | `Q4:`, `R12:`, `refusals leave…` (the path read blocks on the FIFO / follows the symlink); its swap half is the same class as Q5e, which the reverse-swap spec kills |
| Q6a mode 0644 only (O_EXCL kept) | KILLED | `Q6:` |
| Q6b O_EXCL dropped only (0600 kept) | KILLED | `Q6:` |
| Q7 `.partial` `w`/0644 (optional) | SURVIVED | accepted as near-equivalent by the card (chmod 0600 follows, `removeIfExists` right before, umask 077) |

Q6 was split into one mutant per conjunct (the implementer's Q6 changed both at once); each half has its own kill.
Q5d and Q5e are QA's nearest-alternative mutants of the B1 class. Both are killed, so the pins cover the split
read in either order, not only the one literal edit.

Positive control (`mutants-baseline-nopins.txt`): same tree with the new spec file removed (51 specs). Q1, Q2, Q4, Q5,
Q5d, Q5e, Q6a, Q6b all SURVIVE, so every kill above is due to the new file.

## Other checks (`checks-summary.txt`)

New spec file 5/5 repeats green; full api suite 58 files / 1410 tests; `pnpm -r run typecheck` clean;
scan-test-data PASS (0 findings); gitleaks over `origin/master..pr294` with the repo config: no leaks. CI run
53271419961 is all green, and both the unit and the integration job logs list
`tests/ops-backup-restore-pins.test.ts (8 tests)`, so the new specs run in CI.

## Bounded notes (non-blocking)

- The new spec file is not prettier-formatted. The same holds for master's `ops-backup-restore.test.ts` and
  `restore.ts`, and the package lint script is `prettier --check . || true`, so this is pre-existing repo state.
- Spec design read cold: the `node:fs` mock is pass-through with per-spec hooks reset in `afterEach`; Q5 asserts
  that the swap actually happened (`swapped`, path hash = genuine) before it concludes anything; Q4 runs the real CLI
  as a child process under a 15 s SIGKILL timeout, so a regression fails the spec instead of freezing the worker.
