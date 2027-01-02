# t_7a4e5e55 — weekly full-history secret scan: master tip pinned and verified, branch-only false positives baselined

## What changed

* `.github/workflows/secret-scan-full-history.yml`
  * `actions/checkout` now uses `ref: master` (with `fetch-depth: 0`). The scan
    still covers every fetched ref, but the config and baseline it applies come
    from the checked-out tree, which is now the master tip for `schedule` and for
    a `workflow_dispatch` started from any branch.
  * New step `verify HEAD = live origin/master tip, print scan scope`. It prints
    `HEAD`, `refs/remotes/origin/master`, `git ls-remote origin refs/heads/master`,
    the commit counts (master, all refs) and the number of refs. It fails the run
    if HEAD is not the live master tip. The same facts go into the job summary.
* `.gitleaksignore`: two commit-scoped fingerprints (group G9).
* `docs/security/gitleaks-baseline.md`: group G9 with the justification.

## Scope decision (AC2)

The scan keeps **all refs**, as designed in t_76461419: a leak pushed to any
branch of a public repository is exposed even if it never reaches master. The
architect's decision on the card (2027-01-01) says the same: the listed false
positives go into `.gitleaksignore` with a justification. Neither branch was
deleted. Both are cited on the board (t_9153d518; t_2d3834a5 and t_c1c9b52e).

## About the original finding

qa withdrew the main finding on the card (comment of 2027-01-01): `headSha`
stayed at `3e7ef63` because master got no commit between 2026-11-03 and
2026-12-29. Checked again here: `git log origin/master --since=2026-11-04
--until=2026-12-28T05:00` returns 0 commits, and `3e7ef63` is dated
2026-11-03T20:55Z. The workflow already scanned the tip. This change makes that
explicit and checked, so it can never drift silently.

## Local proof (gitleaks 8.24.3, the pinned version)

Script: the `local-scan.sh` file in this directory (same scope as
gitleaks-action v2 on schedule/dispatch: no `--log-opts`, so `git log -p -U0
--full-history --all`; `--redact`). BEFORE runs in a temporary worktree of
`origin/master`, because gitleaks always loads the scanned directory's
`.gitleaksignore`.

| file | content |
|---|---|
| `scope.txt` | master `592a007`, 233 refs, 904 commits on all refs, 268 on master |
| `before-log.txt` / `before.json` | master's baseline: `776 commits scanned`, `leaks found: 2`, exit 1. The JSON (values `REDACTED`) holds exactly the two G9 fingerprints |
| `after-log.txt` | this branch's baseline: `776 commits scanned`, `no leaks found`, exit 0 |

gitleaks 8.30.1 gives the same result (2 findings before, `no leaks found`
after). The branch range scan (`gitleaks detect --log-opts=origin/master..HEAD`)
is clean too.

## CI proof (AC1 / AC3)

`workflow_dispatch` from this branch, run
[53290555683](https://github.com/zeldadil/password-manager/actions/runs/53290555683)
(job 165033785275). Excerpt: `ci-run-53290555683-excerpt.txt`.

* Checkout: `ref: master`, `git checkout --progress --force -B master refs/remotes/origin/master`.
* Verification step: HEAD = `refs/remotes/origin/master` = `ls-remote` =
  `592a0071f5b3fcb7e821246ae77d8703086c21eb` (the master tip at dispatch time);
  268 commits on master; 233 refs; 905 commits on all refs (this branch adds one).
* gitleaks: `777 commits scanned` (the local 776 plus this branch's commit),
  `leaks found: 2`: exactly the two G9 fingerprints.

The run is **red on purpose**. Because of `ref: master`, a dispatch from the
branch applies **master's** baseline, which does not have the G9 entries yet. So
this run also serves as the negative control: without the entries, the all-refs
scan goes red on exactly these two findings and on nothing else. The green run
with the G9 baseline can only happen once this PR is on master:
`gh workflow run secret-scan-full-history.yml --ref master`, or the scheduled
run of Monday 2027-01-04 04:23 UTC.
