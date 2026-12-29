# Evidence: t_e4a349d2 (DOC-001e.2), offline relative-link check in CI

- **Card:** `t_e4a349d2`, child of `t_42c50272` (DOC-001e). It replaces
  `t_56490bf2`, `t_d7c21957` and `t_08b05087`.
- **Branch:** `docs/t_e4a349d2-relative-link-check`, from `master` at `4df306a`.
- **PR:** [#173](https://github.com/zeldadil/password-manager/pull/173).
- **Local machine:** Node v22.23.4. All file paths are relative to the
  repository root.
- **Data:** every example is synthetic. Domains use the reserved `.test` TLD
  (RFC 2606).

## What was built

`scripts/qa/validate-docs.mjs` has a new opt-in check, `links` (check 6). The
other 5 checks do not run unless they are asked for:

```sh
node scripts/qa/validate-docs.mjs --checks=links --all-md
```

- **File set:** every `.md` file tracked by git (`git ls-files`), except
  `tests/evidence/**` at any depth.
- **Links checked:** inline links, images, `<angle>` destinations and reference
  definitions. Links inside fenced code blocks and inline code spans are ignored.
- **Files:** the target path is percent-decoded, then resolved from the linking
  file's folder (or from the repository root when it starts with `/`). It must
  exist as a file or folder, and it must stay inside the repository.
- **Anchors:** a `#fragment` on a `.md` target must match one of:
  - a heading slug, computed with GitHub's rules: lower case, punctuation removed,
    spaces turned into `-`, and `-1`/`-2` added to duplicates. ATX and setext
    headings both count, but headings inside fences do not;
  - an explicit `id="…"` or `name="…"` attribute.
- **Offline:** a link that starts with a scheme (`https:`, `mailto:` …) or with
  `//` is counted as skipped and never fetched. The script only imports Node
  built-ins, so the CI step needs no install.
- **Exit codes:** 0 when every link resolves (`RESULT: PASS`), 1 when a link is
  broken (`RESULT: FAIL`), 2 for an unknown check or option.
- **Existing callers:** called without `--checks`, the script behaves as on
  `master`: same 5 checks, same verdict, same output, plus one `checks:` header
  line. I compared master's script and this one on `TEST_STRATEGY.md` and on
  `README.md docs/development/setup.md` with `diff`; no other line differs.

`scripts/qa/validate-docs.links.selftest.mjs` proves the check is not vacuous.
Each of its 39 cases builds a temporary git repository, runs the validator as a
subprocess and checks the exit code and the message.

## Acceptance criteria

| # | Criterion | Evidence | Result |
|---|---|---|---|
| 1 | Relative links (files and anchors) in every tracked `.md` except `tests/evidence`; offline; reuses `validate-docs.mjs` | `01`, `02` | PASS: 34 files, 36 relative links; self-test 39/39 |
| 2 | Broken relative links on master fixed; the check exits 0 | `01`, `03` | PASS: master `4df306a` had **0** broken relative links, so there was nothing to fix |
| 3 | Added to `docs-lint`; a deliberately broken link fails the job (log) | `05`, `06`, `04` | PASS: green run 52559404586, red run 52559302722 |

### Criterion 2: why no link was changed

- The new check found no broken relative link on `master` at `4df306a` (`01`).
- An independent tool agrees: `remark-cli@12.0.1` with
  `remark-validate-links@13.0.2` reports no warning on the same file set (`03`).
  This tool ran on the local machine only and is not part of CI.
- Anchor rules were cross-checked against `github-slugger`, the library GitHub's
  slug rules are ported in:
  - I generated one link to every heading of every tracked `.md` file with
    `github-slugger` and ran the new check on that probe file.
  - The first run found one difference, a bug in my own code: a `<tag>` inside
    a heading's code span was stripped as HTML (`WORKTREE_STRATEGY.md`).
  - I fixed it, added a self-test case for it, and the probe then passed.
  - The probe file was a scratch file. It was deleted and is not committed.

So the docs had nothing to fix, and I did not invent fixes to show a diff.

## Files

| File | What it shows |
|---|---|
| `01-links-all-md-pass.txt` | Full run of `--checks=links --all-md` on the branch: 34 files, `RESULT: PASS`, exit 0 |
| `02-selftest.txt` | Self-test, `--verbose`: 22 links that must resolve (A), 10 that must fail (B), 7 file-selection and option cases (C); 39/39, exit 0 |
| `03-remark-crosscheck.txt` | Independent cross-check with `remark-validate-links`: no warning, exit 0 |
| `04-negative-local.txt` | Local negative control. One broken anchor in `docs/development/setup.md` and one link leaving the repository in `README.md` give two `ERROR` lines, `RESULT: FAIL`, exit 1. Both edits were reverted after the run |
| `05-ci-green-pr173.txt` | CI run on PR #173: all 10 jobs pass; the `docs-lint` log of the 3 doc steps |
| `06-ci-red-negative-control.txt` | CI negative control: `docs-lint` fails on the deliberate broken link |

## CI runs

- **Green: `05-ci-green-pr173.txt`.**
  - Run [52559404586](https://github.com/zeldadil/password-manager/actions/runs/52559404586),
    `pull_request`, head `543ffa8`.
  - All 10 jobs passed. In `docs-lint`: markdownlint `Summary: 0 error(s)`, link
    check `RESULT: PASS`, self-test `39/39 passed`.
  - The later commit that adds this evidence folder only adds files under
    `tests/evidence/`, which the check skips. Its CI run is reported on the card.
- **Red, negative control: `06-ci-red-negative-control.txt`.**
  - Run [52559302722](https://github.com/zeldadil/password-manager/actions/runs/52559302722),
    started with `workflow_dispatch` on the throwaway branch
    `docs/t_e4a349d2-negative-control`, head `14779c0`.
  - That head is `543ffa8` plus one test commit, which appends
    `[broken on purpose](docs/development/does-not-exist.md)` to `README.md`.
    The test commit is not part of PR #173, and the branch must never be merged.
  - `docs-lint` failed at the link-check step: `ERROR [README.md] links: … line 286:
    "docs/development/does-not-exist.md" (no such file or directory …)`,
    `RESULT: FAIL`, `Process completed with exit code 1`.
  - **Same run, a failure not caused by this change:** `secret-scan` also failed.
    Its gitleaks SARIF artifact reports the same single finding as in the
    DOC-001e.1 negative control: `generic-api-key` in
    `architecture/adr/ADR-008-auth-protocol-pm-v1.md:239`, commit `bad3fea`.
    See `tests/evidence/t_d4cbe6c1/README.md`, "CI runs". A `workflow_dispatch`
    run scans all branch history, while `pull_request` and `push` runs do not.
    The green run above has `secret-scan: success`.

## Limits

- A new Markdown file is only checked after `git add`, because the file list
  comes from git.
- `#L10`-style fragments on non-Markdown targets (source files) are not checked,
  because GitHub creates them from line numbers, not from headings.
- Indented code blocks are not detected, because they cannot be told apart from
  list continuations without a full Markdown parser. A link in one is checked
  like any other link, so the failure mode is a false positive (the job goes red),
  never a hidden broken link. markdownlint does not forbid indented blocks here:
  MD046 runs with its default style, `consistent`. On `master`, the independent
  `remark` parser (`03`) reports no broken link, so no false positive exists today.
- `docs-lint` is not a required status check in branch protection. Making it
  required is outside this card.

## Reproduce

```sh
node scripts/qa/validate-docs.mjs --checks=links --all-md   # exit 0
node scripts/qa/validate-docs.links.selftest.mjs            # 39/39, exit 0
```
