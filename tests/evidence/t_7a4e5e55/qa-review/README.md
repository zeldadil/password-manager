# QA review of PR #298 (t_7a4e5e55): weekly full-history secret scan

Reviewer: qa (review run 2772), 2027-01-02. Reviewed head `a21af9db3c4304f0de983a52bcf43c194dcfea55`,
master tip `592a0071f5b3fcb7e821246ae77d8703086c21eb` (live `ls-remote` at review time).
Round 1 of the review, artifact lens (cold read of the diff), then every handoff claim re-executed.

## How it was run

`review.sh` (this directory) runs in one go, output in `review-out.txt`:

* gitleaks **8.24.3** (the version pinned in the workflow), downloaded from the GitHub release and
  checked against `gitleaks_8.24.3_checksums.txt` (`OK`).
* A fresh `git init` + fetch with the same refspec `actions/checkout` uses with `fetch-depth: 0`
  (`+refs/heads/*:refs/remotes/origin/*  +refs/tags/*:refs/tags/*`), then
  `git checkout --force -B master refs/remotes/origin/master`, as in the CI log.
* The scan command is the gitleaks-action command from the CI log (`detect --redact -v --exit-code=2`, no
  `--log-opts`, so every ref). Output was written as JSON and text; values are `REDACTED`.

## Results

| # | check | result |
|---|---|---|
| A | master tree, master baseline | `783 commits scanned`, `leaks found: 2`, exactly the two G9 fingerprints (`scan-A-master.txt`) |
| B | PR #298 merged no-ff onto master (post-merge simulation) | `check-gitleaksignore: OK — 499 commit-scoped fingerprints`; `783 commits scanned`, **`no leaks found`**, rc 0 (`scan-B-merged.txt`) |
| M1 | mutant: drop the 3850f4a entry | 1 finding, that fingerprint only |
| M2 | mutant: drop the 35736cf entry | 1 finding, that fingerprint only |
| M3 | mutant: 3850f4a entry with line 41 instead of 42 | 1 finding comes back, so the entry is line-exact and not a file-wide bypass |
| V1 | verify step, HEAD = master tip | rc 0, prints 592a007 / 268 master commits / 239 refs / 911 all-ref commits, job summary written |
| V2 | verify step, HEAD = PR head (a wrong checkout) | rc 1, `::error::checked-out HEAD is not the current master tip` |
| V3 | verify step, stale fetch (HEAD and tracking ref both one commit back) | rc 1, same error (caught by `ls-remote`) |
| V4 | verify step, HEAD right but tracking ref stale | rc 1, same error |
| V5 | verify step, `ls-remote` fails | rc 128 (fails closed under `set -euo pipefail`) |
| L | `actionlint` on the PR workflow | clean |

The verify step was taken from the PR's workflow file itself (awk extraction into `verify-step.sh`,
19 non-empty lines, sha256 `703254f609c913c0a350fd87d160443b57475f7b63432c5f6615487fd6cebfbb`), not retyped.

Counts differ from the backend's (776/777 scanned, 233 refs, 905 commits) because branches were pushed between
the two runs (239 refs, 911 commits now). The master count (268) and the master sha are the same.

## CI dispatch 53290555683, re-read

Job 165033785275 log fetched with `gh api .../actions/jobs/165033785275/logs`
(sha256 `b0f6a60282bbcc283cef4e6b840e75c5da3a1c23b8208ff245cb6d8a6a1b6fa8`, 822 lines, not published). It shows:
`git checkout --progress --force -B master refs/remotes/origin/master`; HEAD = `refs/remotes/origin/master` =
ls-remote = `592a0071…`; 268 commits on master, 233 refs, 905 commits on all refs; `777 commits scanned`,
`leaks found: 2`, exactly the two G9 fingerprints (README.md line 42 and mutate.py line 35). The run used the
workflow at `73a3abc`. `git diff 73a3abc a21af9d` on `.github`, `.gitleaksignore`, `docs` and `scripts` is empty.

## Other facts checked

* Both commits are on no master ancestry; each is contained only in its own branch
  (`origin/docs/t_9153d518-docker-setup`, `origin/qa/t_2d3834a5-review`). Both are dated after the last green
  scheduled run (2026-12-28), which is why that run was green.
* The two flagged lines hold no value: an empty `JWT_SECRET=` followed by the image name, and a mutant string
  whose right-hand side is `input.masterPassword`.
* PR #254 is CLOSED (head `docs/t_9153d518-docker-setup`) and PR #185 is MERGED, as the G9 text says.
* PR #298 checks: 13/13 pass. No other open PR touches the three changed files.
* Sibling t_e8647881 changes `.gitleaks.toml` only (architect's decision); it does not conflict with this change.
