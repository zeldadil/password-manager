# QA review — t_41f1c1ec, PR #288 (round 2)

Reviewer: qa (review lane). Round 2 follows one `changes_requested` round, so I led with the **execution** lens: I
checked out the work, ran it, rebuilt the images, re-ran my own round-1 probes against the new code, and mutated every
new spec. Everything below comes from runs I made myself. None of it is copied from the implementer's evidence.

- Reviewed: PR head `0320da53ab28cd63ee50972a731235b303dd6d69`, merged with no conflict onto the current `origin/master`
  `b706b2e9a0e6c362f8f2a0f73daa7505dffd50b3`, giving local merge `6040435`. Master has moved since CI ran, but only in
  web files (`t_21e1cd4b`, `t_b60f309d`). No deploy or api file changed.
- Toolchain: node v22.23.5 (the CI major), pnpm 9.12.0, `pnpm install --frozen-lockfile`.
- Images: `docker build --target backup` from the merge, tag `pm-qa-rv288r2-backup:probe`, age 1.1.1. The control
  image was built from c896ad2 and tagged `pm-qa-rv288r2-old:probe`. I used QA-only tags, so the live `:local`
  images were not touched.

## Round-1 findings, re-tested

| Item | Round 1 | Round 2 (this run) |
|---|---|---|
| **B1** restore hash/decrypt TOCTOU (blocking) | 5/20 forged restored | **0/20 and 0/100 forged** (`toctou-out-n20.txt`, `toctou-out-n100.txt`). The probe script is byte-identical to round 1. **Positive control on this host today**, same probe on the c896ad2 image: **4/20 forged** (`toctou-out-old-c896ad2.txt`). So the probe can still fail here, and its 0 is real. |
| B1, second attack shape (new) | — | The attacker rewrites the **same inode in place** (ftruncate+write loop, no rename): 1 genuine and 19 refused (SHA mismatch) out of 20, **0 forged** (`nonregular-out.txt`). |
| R1 post-write verification | SURVIVED | **KILLED** by the new R1 spec |
| R3 integrity_check ignored | SURVIVED | **KILLED** by both new R3 specs (backup and restore) |
| R4 clear DB in backup dir | SURVIVED | **KILLED** by R4/B1 |
| R11 dir not restrictable to 0700 | SURVIVED | **KILLED** by the new R11 spec. The mutant is my round-1 one, run on its own (`qa-mutants-r11.txt`). |
| R12 non-regular archive | SURVIVED | **KILLED** twice: fstat check removed (R12a), and O_NOFOLLOW removed (R12b). Real image: a symlink with the right SHA-256 is refused, and so is a FIFO (in 230 ms, no hang). |
| `api_running()` fail-open | fail-open | **fail-closed**. Shim probe (`wrapper-probe-out.txt`) with a `docker` stub first on PATH. The PR wrapper refuses running, restarting, paused, removing, exited+running, and a failing `compose ps`, and lets exited, created and no-container through. Control with the c896ad2 wrapper: paused, removing and a failing ps **ran the restore container**. |

## Handoff claims re-checked

- ops specs: 3 files, **51 passed**. `tsc --noEmit` is clean. Full api suite: **56 files / 1382 passed** on master+PR.
- CI run 53205788001 (event `pull_request`, head 0320da5): 11/11 jobs success. I read the job logs through the API.
  - `docker-images` job 164763082493, sha256 `f1b86b458dad77fa0b185c11ef9ac52a1c04100425fa57542b0620e119f1e4b1`: the drill
    section has **57 PASS, `== result: 0 failure(s)`**. The paused and failing-ps checks and the "private copy" 1/7 line
    are all present.
  - `unit` 164763197169, sha256 `f0d619670ee6a24b79bc2ab9d446449da67bf81cb17ba73879cb6b7c01e06a4c`, and `integration`
    164763197198, sha256 `667516b755165955d3f194d609e0c0f00cf74f3cd91e9d7323eee15829749ed3`: `ops-backup-restore` (22),
    `ops-pre-migration` (12) and `ops-archive` (17) run in **both** jobs. api unit: 1382 passed.
- **Local drill on the merge with current master** (`qa-drill-out.txt`): **57 PASS, 0 failure(s), exit 0**. I used the
  implementer's export harness, re-pointed to network 172.31.254.x, port 18553 and project `pm-qar2-drill`, so the
  operator stack was not touched. The project was cleaned up afterwards (0 containers, 0 volumes). AC3 is reproduced
  end to end: backup, then `down -v`, then restore, then the account unlocks and its entry decrypts to the same secret,
  and the old refresh token gets 401. An altered archive is refused, with the recorded SHA and with its own SHA. AC4:
  "none of 9 secret values appears in the drill output or the container logs". The host LAN IP is redacted in the
  published copy.
- gitleaks, git mode with the repo config, over `origin/master..pr288`: **no leaks found**.

## Reviewer mutants (`qa-mutants.py` → `qa-mutants.txt`, control 51/51, `src clean` at the end)

I re-derived the implementer's 9 round-2 mutants independently: **B1a, B1b, R4, R12a, R12b, K1, R1, R3 and R11, all
KILLED**. Each was killed by the spec named after it. K1 is killed by the refusal/data-dir specs, and R11 was run
separately (`qa-mutants-r11.txt`).

Survivors. All of them are on **correct shipped code**, so none blocks:

- **Q5, B1 class, different timing.** The mutant keeps the private copy but hashes by re-reading the backup-dir path.
  The B1 spec swaps only when age starts, so a swap between the copy and the hash is not pinned. The shipped code
  hashes the same fd it copies, and the probes above show it is safe.
- **Q4: `O_NONBLOCK` removed.** A FIFO in `PM_BACKUP_DIR` would then hang the restore. The shipped code refuses it in
  230 ms.
- **Q1 / Q2: backup post-write verification conjuncts.** Neither "on-disk bytes == hash of age output" nor ".sha256 ==
  hash" is pinned on its own. The R1 spec kills only the header conjunct (Q3, KILLED).
- **Q6 / Q7: private copy 0644/non-exclusive, `.partial` `w` instead of `wx`.** Near-equivalent: both paths are
  `removeIfExists`'d right before the open, and the data dir is not attacker-writable.
- **K1b** (no removal right after decrypt): equivalent, because `finally` removes the copy.

These are tracked in follow-up card **t_7a62a0c5** (backend, triage, child of this card): add specs that kill Q5, Q4,
Q1 and Q2.

## Still open, not this card's to decide

- `docker-images`, the job that runs the drill, is not a required check (ADR-012 §7). That is architect's decision. It
  was already noted in round 1.
- PR body still describes round 1. Card comment 1804 is the round-2 summary.
