# Evidence — t_530614fe (DOC-001e.3)

Synthetic-examples policy and `policy-hygiene` check on every tracked `.md`, in the `docs-lint` job.
PR: [#175](https://github.com/zeldadil/password-manager/pull/175), branch
`docs/t_530614fe-synthetic-examples-policy`, base master `eb3138b`. Files below are raw outputs, kept as captured
(only local absolute paths were replaced by `<repo>` / `<home>` / `<scratch>`).

## Acceptance criteria → evidence

| # | Criterion | Evidence |
|---|---|---|
| 1 | Policy doc, three rules | [`docs/process/synthetic-examples-policy.md`](../../../docs/process/synthetic-examples-policy.md) (in the PR) |
| 2 | Hygiene check runs on all `.md` in `docs-lint`; motivated exceptions | `05`, `02`, `01`; list: [`validate-docs.hygiene-exceptions.json`](../../../scripts/qa/validate-docs.hygiene-exceptions.json) |
| 3 | Non-reserved e-mail in a test file turns the job red (log) | `06` (log + fixture) |

## Files

| File | What it shows |
|---|---|
| `01-baseline-master-policy-hygiene.txt` | Before the PR (master `eb3138b`, master validator): 9 files fail with `--all-md`, 4 more under `tests/evidence/**`. These 13 files are what the exceptions list and the SEC-001 fix address. |
| `02-local-docs-lint-steps.txt` | Local run of every `docs-lint` step on the PR branch at `70a8598`: markdownlint 0 errors, links PASS, links self-test 39/39, default mode PASS, full hygiene output on 169 files: 0 errors, 0 warnings. |
| `03-hygiene-selftest-verbose.txt` | `validate-docs.hygiene.selftest.mjs --verbose`: 41/41 cases, listed one by one. |
| `04-mutation-check.txt` | 6 mutations of `validate-docs.mjs` (reserved-TLD match, exception waiver, exact allowlist, evidence selection, reason length, e-mail scan): each makes the self-test fail. |
| `05-ci-pr175-docs-lint-green.log` | CI run 52570413427 (`pull_request`, head `70a8598`), job `docs-lint`, all steps green. The new step scans 169 files: 0 errors, 0 warnings, and logs each waived finding. All 10 jobs of the run succeeded. |
| `06-ci-negative-control-docs-lint-red.log` | CI run 52573532971 (`workflow_dispatch` on `docs/t_530614fe-negative-control`, head `d9fa852`), job `docs-lint`: **only** step 7 "Policy hygiene" fails (`ERROR [tests/negative-control/hygiene-negative.md] ... line 6: non-reserved email domain`, `RESULT: FAIL`, exit code 1). markdownlint, the link steps and both self-tests stay green. |
| `06-negative-control-fixture.md.txt` | The test file added on the throwaway branch (an invented address on the undelegated `.zz` TLD). Stored as `.txt` so this folder stays green. |
| `07-ci-negative-control-first-attempt-md034.log` | First attempt, run 52570931748 (head `1571aa2`). It was red too, but markdownlint also failed (MD034, bare e-mail), so it did not isolate the hygiene step. Kept for transparency. `06` is the clean proof. |

## Notes

- The negative-control branch is not merged and will be deleted after review.
- `--include-evidence` is new. Without it, `--all-md` keeps skipping `tests/evidence/**`, so the links check
  behaves as before.
- Matching rules (reserved TLDs, allowlist, secret shapes) are unchanged from master.
  `example.com` is still not allowed, as lessons-learned §8 already requires.
  See the PR body for the open question to architect.
