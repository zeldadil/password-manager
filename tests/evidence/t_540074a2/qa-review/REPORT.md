# QA review — t_540074a2 / PR #253 (round 1)

Reviewer: qa. Reviewed head: `3b1385cae1d35be97e5ed94e453f6c0df3c5d2c7` (PR #253), based on master `fd9ccb9e174182e7d135d747af30e68c08ad3726` (= current master at review time, merge-base identical).

## Diff read cold (artifact lens)
Only `deploy/smoke/compose-smoke.sh` changes in code (+31 lines in phase 1, after `/health`), plus `tests/evidence/t_540074a2/*`. No Dockerfile/compose change.
- (a) `POST /auth/prelogin {"identifier":"smoke@example.test"}` through the proxy must answer 200 with `"salt":"`.
- (b) `compose exec -T api node -e …` opens `DATABASE_URL` read-only (`fileMustExist`) and the `__drizzle_migrations` row count must equal `grep -c '"tag":'` of the source `_journal.json` (6).
Both are wrapped `|| true` so a failing exec/curl lands in `fail`, not in an `set -e` abort.

## Independent mutation run (execution)
Script: `qa-mut.sh` (this folder). Each run is a `git archive` export of the head. In the export only, network moved to 172.31.254.0/29 and images tagged `pm-qa540-*`, port 19443, so the operator stack (`password-manager`, 172.31.250.0/29) and the `pm-docs` stack (172.31.253.0/29) were left alone. LAN address replaced by `LAN-HOST` in the transcripts.

| run | image | smoke | exit | PASS/FAIL | failing checks |
| --- | --- | --- | --- | --- | --- |
| control | unmodified | PR head | 0 | 35/0 | — |
| m5 | CMD without `migrate.ts` | PR head | **1** | 33/2 | prelogin → 500; `no such table: __drizzle_migrations` |
| m5-oldsmoke | same m5 image | master fd9ccb9 | 1 | 32/1 | `GET /vault Referrer-Policy missing` only — unrelated false FAIL (see below); no migration check exists, so the M5 survival is reproduced |
| partial-build | image + source both with 5/6 migrations | PR head | 0 | 35/0 | — (expected: the check compares the image with the journal of the same checkout) |
| partial | image with 5/6 migrations, source journal 6 (no rebuild) | PR head | **1** | 34/1 | `api database migrations, expected 6: 5` |

So: check (a) and check (b) each kill M5 on their own, and check (b) also kills the "image ships an incomplete migrations folder" mutant, which confirms the implementer's extra claim. Prelogin correctly passes on the partial mutant (the `users` table exists).

## CI
Run 52997068717 (`pull_request`, head 3b1385c): all 11 jobs success, `e2e` included. `docker-images` job 164093707549 log (sha256 `e438a9d6bc2bfde812bb9c68894ef023aac1fe214aa05e05661b8710db8d9346`) shows 35 PASS including `PASS  POST /auth/prelogin → 200 with salt …` and `PASS  api database records 6/6 migrations of the journal`, `== result: 0 failure(s)`. Excerpt: `ci-52997068717-docker-images.excerpt.txt`.

## Implementer evidence check
`control.txt` 35/0 exit 0, `mutant.txt` 33/2 exit 1 with the two named failures, `mutant-old.txt` 33/0 exit 0 — matches the README and handoff. `gitleaks detect --no-git -c .gitleaks.toml` on `tests/evidence/t_540074a2`: no leaks. No `JWT_SECRET=`/`PRELOGIN_FAKE_KEY=` value, no 64-hex / 44-char base64 string in the transcripts.

## Findings (non-blocking)
1. **Flaky false FAIL, pre-existing in the smoke since PR #249:** `printf '%s\n' "$h" | grep -q…` under `set -o pipefail` can return 141 (SIGPIPE on printf after grep -q exits), so a present header reads as missing. Observed live in `m5-oldsmoke.txt`; isolated with `pipefail-probe.sh` → `pipefail-probe.out.txt` (published run: 813 B block 2 false fails / 3000, 70 KB block 216 / 300; an earlier unpublished run of the same script printed 1 / 3000 and 211 / 300). It only produces false FAILs (red CI), never a false PASS. PR #253 adds one more instance (the prelogin `"salt":"` check). Follow-up card **t_db0a193d** (backend, triage, child of this card) fixes all occurrences at once.
2. The implementer's transcripts contain the host's RFC1918 LAN address (no secret; the address already appears once on master in `tests/evidence/t_99248680/live.sh`). qa practice for this public repo is to replace it (`LAN-HOST`), as done here. Hygiene only, not a blocker.
