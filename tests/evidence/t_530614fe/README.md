# Evidence — t_530614fe (DOC-001e.3)

Synthetic-examples policy and `policy-hygiene` check on every tracked `.md`, in the `docs-lint` job.
PR: [#175](https://github.com/zeldadil/password-manager/pull/175), branch
`docs/t_530614fe-synthetic-examples-policy`, updated on master `bbe2a40` (merge commit `097e843`). Files below are raw outputs, kept as
captured (only local absolute paths were replaced by `<repo>` / `<home>` / `<scratch>`). CI logs are stored as
`.txt` because `.gitignore` ignores `*.log`.

## Acceptance criteria → evidence

| # | Criterion | Evidence |
|---|---|---|
| 1 | Policy doc, three rules | [`docs/process/synthetic-examples-policy.md`](../../../docs/process/synthetic-examples-policy.md) (in the PR) |
| 2 | Hygiene check runs on all `.md` in `docs-lint`; motivated exceptions | `05`, `02`, `01`; list: [`validate-docs.hygiene-exceptions.json`](../../../scripts/qa/validate-docs.hygiene-exceptions.json) |
| 3 | Non-reserved e-mail in a test file turns the job red (log) | `06` (CI log + fixture) |

## Files

| File | What it shows |
|---|---|
| `01-baseline-master-policy-hygiene.txt` | Before the PR (master `eb3138b`, master validator): 9 files fail with `--all-md`, 4 more under `tests/evidence/**`. These 13 files are what the exceptions list and the SEC-001 fix address. |
| `02-local-docs-lint-steps.txt` | Local run of every `docs-lint` step at `e537a18` (after the merge of master `bbe2a40` and the `matchAll` fix): markdownlint 0 errors, links PASS, links self-test 39/39, default mode PASS, hygiene self-test 42/42, full hygiene output on 173 files: 0 errors, 0 warnings (12 files have waived findings). |
| `03-hygiene-selftest-verbose.txt` | `validate-docs.hygiene.selftest.mjs --verbose` at `e537a18`: 42/42 cases, listed one by one. The new case: a waived secret no longer hides a second value of the same shape on the same line. |
| `04-mutation-check.txt` | 7 mutations of `validate-docs.mjs` (reserved-TLD match, exception waiver, exact allowlist, evidence selection, reason length, e-mail scan, every secret match per line): each makes the self-test fail (7/7). |
| `05-ci-pr175-docs-lint-green.txt` | CI run **52585949259** (`pull_request`, PR #175, head `eee079c`): all 10 jobs green. Log of job `docs-lint`: markdownlint 0 errors, links PASS, links self-test 39/39, "Policy hygiene" `RESULT: PASS`, hygiene self-test 42/42. The commit after `eee079c` only adds this log and this README line. |
| `06-ci-negative-control-docs-lint-red.txt` | CI run 52573532971 (`workflow_dispatch` on `docs/t_530614fe-negative-control`, head `d9fa852`), job `docs-lint`: **only** step 7 "Policy hygiene" fails (`ERROR [tests/negative-control/hygiene-negative.md] ... line 6: non-reserved email domain`, `RESULT: FAIL`, exit code 1). markdownlint, the link steps and both self-tests stay green. |
| `06-negative-control-fixture.md.txt` | The test file added on the throwaway branch (an invented address on the undelegated `.zz` TLD). Stored as `.txt` so this folder stays green. |
| `07-ci-negative-control-first-attempt-md034.txt` | First attempt, run 52570931748 (head `1571aa2`). It was red too, but markdownlint also failed (MD034, bare e-mail), so it did not isolate the hygiene step. Kept for transparency. `06` is the clean proof. |

## Notes

- The negative-control branch is not merged and will be deleted after review. The negative control ran before
  the update on master; that update and the `matchAll` fix do not touch the e-mail rule it exercises (mutation 6 in `04`
  shows the e-mail scan is still covered by the self-test).
- `--include-evidence` is new. Without it, `--all-md` keeps skipping `tests/evidence/**`, so the links check
  behaves as before.
- Matching rules (reserved TLDs, allowlist, secret shapes) are unchanged from master. The only behaviour change
  is that every secret-shaped match on a line is now checked, not only the first.
- `example.com` is not allowed and stays refused, as lessons-learned §8 requires (architect decision, review 1223).
