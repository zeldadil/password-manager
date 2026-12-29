# Evidence — t_b99a4111 (DOC-001e.4): Mermaid render check in `docs-lint`

Card: DOC-001e.4, child of `t_42c50272` (DOC-001e, "diagrams render" criterion).
Branch `docs/t_b99a4111-mermaid-render`, based on `origin/master` `dd8121a`.

## What was added

- `scripts/qa/validate-mermaid.mjs`. It lists every `.md` file tracked by git
  (`git ls-files`), minus `tests/evidence/**` and `scripts/qa/fixtures/**`. It
  extracts each ```` ```mermaid ```` / `~~~mermaid` fenced block with CommonMark
  fence rules, so a fence nested in a longer fence is content and is skipped.
  Each block is rendered to SVG with the real Mermaid engine: `mmdc` from
  `@mermaid-js/mermaid-cli@12.2.0`, with `mermaid@12.4.1` and `puppeteer@25.19.0`,
  all pinned and run through `npx`. A block passes only if `mmdc` exits 0 **and**
  writes a non-empty SVG. Exit 0 = all rendered, 1 = at least one failure,
  2 = usage error.
- `scripts/qa/validate-mermaid.selftest.mjs`: the non-vacuity self-test.
  - A. Block extraction (11 cases).
  - B. File selection in a throwaway git repository (subprocess).
  - C. Real rendering of the two fixtures.
- `scripts/qa/fixtures/mermaid-broken.md` (diagram broken on purpose) and
  `scripts/qa/fixtures/mermaid-valid.md`. Both are synthetic, with no real host,
  e-mail or secret.
- Two steps at the end of the `docs-lint` job in `.github/workflows/ci.yml`. Both
  use `if: ${{ !cancelled() }}`, and the existing steps are unchanged.
- `docs/development/setup.md` §8 documents the new check.

## Files

| File | Content | Result |
| --- | --- | --- |
| `01-render-all-md-pass.txt` | Run on the whole repository | 35 `.md` scanned, 2 blocks (`README.md:75`, `architecture/kanban/backlog.md:901`) rendered, exit 0 |
| `02-selftest.txt` | Self-test | 18 passed, 0 failed, exit 0 |
| `03-negative-local.txt` | Negative controls, local | Broken fixture → `FAIL …mermaid-broken.md:7` + parse error, exit 1; `README.md` diagram broken in the working tree → `FAIL README.md:75`, exit 1, then restored |
| `04-ci-green.txt` | CI run 52602353409 of PR #183 (head `de5cd70`) | All 10 jobs succeed; in `docs-lint`, both Mermaid steps succeed (2 blocks rendered, self-test 18/18) |
| `05-ci-red-negative-control.txt` | CI run 52602451511, `workflow_dispatch` on throwaway branch `neg/t_b99a4111-mermaid-red` (`README.md` diagram broken, never merged) | `docs-lint` fails at the render step only, on `FAIL README.md:75` with the parse error; the other 9 jobs succeed |

Neither existing diagram needed a fix (criterion 2): both rendered at the first run.

## Limits

- GitHub renders diagrams with its own Mermaid version. A diagram that passes
  with Mermaid 12.4.1 can still look different, or fail, on github.com.
- The first run downloads about 700 MB of npm and Chromium caches. The CI job has
  no cache for them. On CI the render step took about 25 s (run 52602353409), so
  a separate job was not needed.
- The local runs used a private `npm_config_cache` and `PUPPETEER_CACHE_DIR`.
  CI uses the defaults.
