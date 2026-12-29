# Evidence: t_d4cbe6c1 (DOC-001e.1): markdownlint-cli2 in CI

Date: 2026-12-29. Base: `origin/master` at `d0e53ff`. Branch: `docs/t_d4cbe6c1-markdownlint-ci` (PR #166).

## Acceptance criteria → evidence

| # | Criterion | Evidence | Result |
|---|---|---|---|
| 1 | `.markdownlint-cli2.jsonc` at the root: ignores `node_modules`, `.worktrees`, `tests/evidence`; MD013 = 120 with tables and code blocks excluded; any other disabled rule justified in a comment | `.markdownlint-cli2.jsonc` | Done. **No rule is disabled.** Two rules get a narrower option, each justified in a comment: MD024 `siblings_only` and MD033 `allowed_elements: details, summary`. One extra ignore, also commented: `scripts/qa/fixtures/**` (the `validate-docs.mjs` self-test fixture, invalid on purpose). |
| 2 | `npx markdownlint-cli2@0.14.0` exits 0 on the whole repository; form only | `03-after-branch.txt` (local), `05-ci-green-pr166.txt` (CI), `04-render-diff.txt` | `Linting: 32 file(s)`, `Summary: 0 error(s)`, `exit=0`. |
| 3 | `docs-lint` job in `ci.yml` on push and PR; a test commit with a violation makes it fail | `05-ci-green-pr166.txt`, `06-ci-red-negative-control.txt` | Green on the PR (`pull_request`). Red on the negative control (`workflow_dispatch`). |

## Baseline (before the fixes)

- `01-baseline-master-default80.txt`: default config (MD013 at 80), on `origin/master` → **2,778 findings**, including 2,275 for MD013.
  The card quotes about 2,900 findings and 2,392 for MD013. That count was not made with the same file set; this log is the measured figure.
- `02-baseline-master-projectconfig.txt`: the new project config, on `origin/master` → **1,002 findings**.

## How the files were fixed (all form only)

The scripts are in `scripts/`. Each one was run once, in this order:

1. `npx markdownlint-cli2@0.14.0 --fix`: blank lines around headings, lists and fences; list markers; trailing spaces; bare URLs put inside `<…>`.
   GFM already autolinked those URLs, so the result on GitHub is the same.
2. `scripts/manual_fixes.py`: one-off fixes.
   - MD056: escaped `|` inside code spans in table cells.
   - MD033: escaped the `<raison>` placeholder.
   - MD046: turned one indented block into a fenced block.
   - MD001: an h1 followed by h3 now has h2 for the skipped level.
   - MD040: bare fences get `text`.
3. `scripts/reflow_md013.py`: reflows only the lines MD013 reported. It breaks them at spaces, never inside code spans or links, and never in front of a block marker.
   Continuation lines keep the indentation of the list item.
4. `scripts/md036.py`: puts `<!-- markdownlint-disable-next-line MD036 -->` in front of 12 bold pseudo-headings. They were not turned into headings, because that would add anchors.
   - 4 ADR signature lines;
   - the 7 lead-ins of the `setup.md` checklist (one disable/enable pair);
   - "Platform notes" in `README.md`.
5. Manual follow-ups:
   - four places where `--fix` changed the meaning:
     - `qa-signoff-gate-s10-open-items-t_7dd3b960.md`, two of them. MD018 put a space after a `#17/#18` at the
       start of a line, which made it a heading; the line break was moved so `#17/#18` is mid-line again.
       MD004 turned the `+` of the `` + `workflow_dispatch` `` sub-list (the master rendering issue described
       below) into `*`; the line is joined back onto the sentence;
     - `gitleaks-baseline.md`: `--fix` (MD011) had turned `sha256(value)[:16]` into a link. It is now
       `sha256(value)\[:16]`;
     - `tests/e2e/README.md`: `--fix` (MD037) had joined `E2E-WEB-*/`. The `*` characters are now escaped;
   - one long code span in `architecture/kanban/backlog.md`, split at a space (a line break inside a code span renders as a space);
   - one doubled blank line left by `md036.py`.

**Pitfall found and fixed in commit 2 (`a9f0021`).** The first version of the MD036 comments put an explanation after the rule name, as in `MD036 -- … not headings`. markdownlint reads every word of the comment as a rule name or tag, and `headings` is a tag.
So from `setup.md` line 325 onwards, every heading rule was off, and the first negative control (MD018 in `setup.md`) stayed green. That run, `52523603635`, was cancelled.
The comments now contain only the rule name. The local lint is still at 0, and the negative control went red.

## Rendering check (`04-render-diff.txt`, `scripts/render-diff-blocks.mjs`)

Each changed file is rendered with markdown-it 14 (CommonMark, GFM tables, linkify) at `origin/master` and on the branch. The HTML is compared after whitespace normalisation, one block per line, and every differing block is listed.
`markdownlint` comments and `class="language-text"` are removed before the comparison.

- **20 of 26 files render identically.**
- In the 6 that differ, the wording does not change:
  - `ADR-002`, `ADR-005`: the table cell for the `{ state: "locked" | "unlocked", ts: number }` message was cut at the unescaped `|`. It now renders in full.
  - `CLAUDE.md`: `<raison>` was swallowed as an HTML tag. It is now visible.
  - `qa-signoff-gate-followups-t_527d4720.md`, `qa-signoff-gate-s10-open-items-t_7dd3b960.md`: a skipped heading level went from h3 to h2 (MD001).
  - `qa-signoff-gate-s10-open-items-t_7dd3b960.md`, other blocks:
    - two table rows had the same MD056 problem (`grandfather|pre-epoch|sign-off gate`). They are now one cell again;
    - on master, the source line `` + `workflow_dispatch`, its own file … `` started with `+` and rendered as a
      nested sub-list, cutting the sentence "weekly `schedule: …` + `workflow_dispatch`" in two. It is now inline,
      with the same characters.
  - `PROJECT_BRIEF.md`: MD031 adds blank lines around a fence inside a list item. The list becomes loose, so its items are wrapped in `<p>`. Only the spacing changes.

## CI runs

- **Green: `05-ci-green-pr166.txt`.** Run [52523835508](https://github.com/zeldadil/password-manager/actions/runs/52523835508), `pull_request`, head `a9f0021`. All 10 jobs passed, `docs-lint` included: `Summary: 0 error(s)`.
- **Red, negative control: `06-ci-red-negative-control.txt`.** Run [52523859255](https://github.com/zeldadil/password-manager/actions/runs/52523859255), started with `workflow_dispatch` on the throwaway branch `docs/t_d4cbe6c1-negative-control-2`, head `a3f7cf5`.
  - That head is `a9f0021` plus one test commit, which appends `#Negative control heading …` (MD018) to `docs/development/setup.md`.
  - `docs-lint` failed: `docs/development/setup.md:489:1 MD018/no-missing-space-atx`, `Summary: 1 error(s)`, `exit code 1`.
  - The test commit is not part of PR #166.
  - **Same run, a failure not caused by this change:** `secret-scan` also failed. Its gitleaks SARIF reports one finding: `generic-api-key` in `architecture/adr/ADR-008-auth-protocol-pm-v1.md:239`, in commit `bad3fea`.
    That commit is only on `origin/docs/t_6fa10ed9-adr-008-auth-protocol`, the pre-squash branch of `t_6fa10ed9`. A `workflow_dispatch` run scans that branch's history, but the `pull_request` and `push` runs do not, and the `push` run of its squash `d0e53ff` on master is green. It is reported to architect on the card.

## Reproduce

```sh
npx --yes markdownlint-cli2@0.14.0          # exit 0 on the branch
```
