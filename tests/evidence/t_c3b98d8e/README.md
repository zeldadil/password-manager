# Evidence — QA-002c cross-browser matrix (`t_c3b98d8e`)

Card: QA-002c, Chromium/Firefox/WebKit matrix (split 3/5 of `t_6fabf929`, parent harness `t_6adb0178`).
PR: #217 (branch `qa/t_c3b98d8e-cross-browser-matrix`). Negative-control draft: #218 (closed, not merged).

## What was delivered

- `scripts/qa/e2e-engine-matrix.mjs`: one verdict per Playwright project, read from `test-results/report.json`
  (rules M1–M7, see `tests/e2e/README.md` § Cross-browser matrix).
- `scripts/qa/e2e-engine-matrix.selftest.mjs`: non-vacuity proof on synthetic reports.
- `.github/workflows/ci.yml`, job `e2e`: self-test before the run, then the per-engine verdict step (`if: always()`).
  It writes a job-summary table and one annotation per engine. No new job, no renamed check.
- `tests/e2e/README.md`: rules, the `engine-limitation` annotation, and the engine-difference register D1–D4.

## Acceptance criteria

| AC | Result | Evidence |
|---|---|---|
| 1. Critical paths on the 3 engines as distinct projects, each with its own verdict, and a skipped engine not counted as a pass | met | The projects already existed (`web-chromium`/`web-firefox`/`web-webkit`, from `t_6adb0178`). New: a per-project verdict. On master CI run 52765172658 (`a749184`), `ci-master-a749184-matrix.txt` shows 6/6 PASS, and WebKit really ran: 10 engine tests, 33 web tests (27 passed, 5 pinned `test.fail`, 1 fixme with card id). A WebKit that does not run fails: `local-host-run-matrix.txt`. A silent WebKit skip fails: draft #218, see below. The rules are proven in `selftest.txt`. |
| 2. The 3 engines installed and run in CI, each shown separately in the PR report | met | `playwright install --with-deps chromium firefox webkit` on `ubuntu-latest`. The verdict step on PR #217 prints one line and one annotation per engine and a 6-row table in the job summary (see "CI on PR #217" below). |
| 3. Engine differences documented, no silent per-engine `test.skip` | met | Register D1–D4 in `tests/e2e/README.md`. M4/M7 make a per-engine skip or `test.fail()` fail its engine unless an `engine-limitation` annotation gives the reason. Master has none today: every test has the same status on all 3 engines. |

## WebKit — explicit statement

- **CI:** WebKit runs and passes on `ubuntu-latest` (system libraries installed by `--with-deps`).
- **Local host:** WebKit still **cannot launch** (`webkit-local-launch-error.txt`: 19 missing libraries;
  `playwright install-deps` needs root, `sudo -n` refused). The local run reports `webkit` and `web-webkit` **FAIL**
  (41 unexpected, all on WebKit). The engine is never skipped. One `webkit` test passes locally: "the pinned library
  version is the one under test", which uses no browser page.
- **iOS Safari is not covered.** WebKit desktop is not iOS. The human card `t_144763e4` was archived without being
  run on 2026-12-29 (no device), and the residual risk is carried on `t_bf583105`. The card body still describes
  `t_144763e4` as blocking the release, which is out of date (register D3).

## Files

| File | Content |
|---|---|
| `selftest.txt` | checker self-test, 31/31 |
| `ci-master-a749184-matrix.txt` | checker on the Playwright report artifact of master run 52765172658, plus the report's sha256 |
| `local-host-run-matrix.txt` | checker on a local full `pnpm test:e2e` (host without WebKit libraries), M3 lines counted, sha256 of the full outputs |
| `webkit-local-launch-error.txt` | first WebKit launch error of that local run |
| `ci-pr217.txt` | per-engine step output from CI on PR #217 |
| `ci-pr218-negative-control.txt` | E2E step vs per-engine step on the negative control |

## CI on PR #217 and the negative control #218

- **PR #217**, run 52768894920, job `e2e` 163328474195, head `00fe93e`: success. Self-test step 31/31, `E2E tests`
  green, `E2E per-engine verdict` green with 6/6 PASS. Six check-run annotations, one per engine
  (`e2e chromium: PASS` … `e2e web-webkit: PASS`). See `ci-pr217.txt`.
- **Draft #218** (negative control, closed without merge, commit `0e43b7d` kept as `refs/pull/218/head`): one silent
  `test.skip(browserName === 'webkit')` in `web/vault.spec.ts`. Run 52768937151, job 163328597908. The **`E2E tests`
  step is green** (Playwright: 125 passed, 4 skipped), which is exactly the gap. The **`E2E per-engine verdict` step
  is red**: `FAIL web-webkit … M4_ENGINE_SKIP`, the other 5 engines PASS, and the annotation is
  `failure | e2e web-webkit: FAIL`. See `ci-pr218-negative-control.txt`.
- Full job logs, not committed: sha256 `6597176342022556424da7472e247423765f1fd10cd54a2d3e5859f8bae3a14e` (job
  163328474195) and `d501e6efb180ac700d39a20a15bd23029f710c31fac40bfe0ce55f615663a967` (job 163328597908), fetched with
  `gh api repos/zeldadil/password-manager/actions/jobs/<id>/logs`.

## Defect found and fixed during the work (in the checker itself)

The first M7 version compared `test.fail()` across every engine. On the real local run, WebKit crashed before
the test body, so `test.fail()` was never declared there, and M7 blamed **Chromium and Firefox** for the shared
`test.fail()` pins (10 false M7). Fix: M7 compares only the engines where the test ended `expected`. Regression
case: `C11 launch failure on web-webkit + shared test.fail() → M3 on web-webkit only`.

## Reproduce

```bash
node scripts/qa/e2e-engine-matrix.selftest.mjs
pnpm test:e2e ; node scripts/qa/e2e-engine-matrix.mjs     # needs WebKit system libraries
gh run download 52765172658 -R zeldadil/password-manager -n playwright-report -D /tmp/r
node scripts/qa/e2e-engine-matrix.mjs --report /tmp/r/test-results/report.json --json-out /tmp/r/m.json
```
