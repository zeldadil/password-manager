# t_cc151ab5 — time budget for the CI `e2e` job

Card: `t_cc151ab5` (qa). PR: #299. Negative control: draft PR #300 (closed without merge).
The acceptance criteria were corrected by architect on the card after the first
measurement below: the two 2027-01-02 "hangs" were healthy runs cancelled on an outdated
2–3 min reference.

## 1. Measured durations (basis for every cap)

`e2e-durations.tsv` — every `e2e` job attempt of the last 60 `ci.yml` runs (63 attempts,
2027-01-01/02), from the GitHub API (`durations.sh`). Steps over 20 s are listed with
their seconds. `stats.txt` (`stats.sh`) summarises the 53 green jobs:

| Measure (green jobs) | min | median | p90 | max |
|---|---|---|---|---|
| "E2E tests" step (s) | 711 | 877 | 1054 | 1140 |
| "Install Playwright browsers" step (s), n=50 over 20 s | 21 | 26 | 34 | 2787 |
| job (min) | 12 | 15 | 18 | 63 |

- 30 of the 53 green jobs lasted 15 min or more, so the 15 min first proposed would have
  failed most green runs.
- The browser install step is normally ~26 s. 4 attempts took 671, 771, 1394 and 2787 s:
  `playwright install --with-deps` runs `apt-get` on the runner, and the job log of
  164685757776 shows the Ubuntu mirror serving at ~40–80 kB/s (e.g. `Fetched 7086 kB in
  1min 27s (81.2 kB/s)`, then single packages taking 1–3 min each). The two green jobs of 25 and
  63 min are those slow installs.

Caps chosen (`.github/workflows/ci.yml`, `playwright.config.ts`):

| Cap | Value | Reason |
|---|---|---|
| job `timeout-minutes` | 35 | slowest green job with a normal install 1138 s (19 min), ~1.8x |
| Playwright `globalTimeout` (CI only) | 25 min | slowest green E2E step 1140 s, ~1.3x; 0 of 53 green runs above 1500 s |
| "E2E tests" step `timeout-minutes` | 27 | backstop if Playwright cannot exit after its global timeout |
| "Install Playwright browsers" step `timeout-minutes` | 5 | p90 34 s; a slow-mirror install now fails fast (re-run) instead of eating the E2E budget |

35 ≥ setup (~1) + install 5 + E2E 27 + verdict/upload (~2): the upload always fits before
the job cap.

## 2. The two "blocked" runs of 2027-01-02 (`cancelled-runs.txt`, `runs.sh`)

| Run / attempt | install step | "E2E tests" ran for | cancelled at |
|---|---|---|---|
| 53284510589 / 1 (PR #296) | 771 s | 7 min 57 s | job 21 min |
| 53288227508 / 1 (master 592a007) | 28 s | 15 min 2 s | job 15 min |
| 53263905749 / 1 (master fbb7f85, earlier) | 1394 s | 17 min 30 s | job 41 min |

Every cancelled E2E step was still inside the 711–1140 s green range, so none is a proven
hang. The job logs of cancelled attempts are gone (`BlobNotFound`, HTTP 404) and the
`if: always()` upload did not run on cancellation (steps 10–11 have no conclusion), so no
report exists for them. No test was identified as blocking; the two long jobs came from a
slow browser install plus a normal-length suite.

## 3. Where the 12–19 min go (`duration-breakdown.txt`, `breakdown.sh`)

Five recent green jobs (165021861309, 165007913084, 165001629653, 164995507673,
164991934397; log sha256 in the file):

- Phases: install 21–34 s; webServer start ~5–7 s; tests 777–1090 s. Almost all the time
  is test execution, serial (`workers: 1`).
- Per project, mean of the 5 jobs: web-webkit 323 s (35.6%), web-firefox 310 s (34.1%),
  web-chromium 256 s (28.2%); the engine-level projects (chromium/firefox/webkit) 19 s
  together (2.1%).
- Per spec file, all engines: `a11y-axe` 258 s (28.4%), `performance-large` (1000
  resources) 150 s (16.5%), `security-tamper` 96 s (10.5%), `performance` 83 s (9.2%); the
  other 15 spec files share the remaining 35%.
- Slowest tests: the two authenticated-route axe scans, 30–43 s each per engine; the
  1000-row search perf test, 18–23 s per engine.

Reduction without losing coverage (separate card): run the three `web-*` projects as a
3-engine job matrix, each with its own API + web stack, which keeps `workers: 1` and the
shared-clock constraint inside each job. Expected E2E wall time ≈ the slowest engine
(~5.5 min) instead of the sum (~15 min). Removing the apt step from the critical path
(Playwright container image or cached system deps) would also remove the slow-mirror
installs.

## 4. Stuck-test reporter and the local hang probe

When `globalTimeout` fires, Playwright 1.63 reports the test it stopped as "did not run"
(`status: skipped`, no error, no attachment; `local-hang-report-summary.json`), so neither
the console nor the HTML report names the stuck test. Locally, the orphaned worker still
wrote `trace.zip`, `video.webm`, a screenshot and `error-context.md` ("Channel closed")
into `test-results/<test>/` about 9 s after the main process had exited (exit 11:39:35,
`trace.zip` 11:39:44); a copy taken right at exit did not contain them. So the stuck
test's trace is not guaranteed to be in the artifact (see §5 for what CI uploaded).
`tests/e2e/support/stuck-test-reporter.ts` names the test (stderr, `::error` annotation,
job summary, `test-results/stuck-tests.json`), which does not depend on that race.

- `local-hang.txt` (`localhang.sh`, probe spec `qa-hang.probe.spec.ts.txt`): real config
  with `CI=1`, global timeout lowered to 150 s on the CLI. Exit 1 after 152 s; HTML and JSON
  reports written; the reporter names `qa-hang.probe.spec.ts:10` (running for 144 s).
  `local-stuck-tests.json` is the file it wrote in that run.
- `local-green.txt` (`localgreen.sh`): control, smoke spec green, exit 0, no stuck-test
  output and no `stuck-tests.json`.

The scripts were run from the card's scratch workspace, with the repo clone in `./repo`.

## 5. CI proof

- `ci-green-runs.txt` (`green.sh`): 3 green `e2e` jobs on head 54d5203 (the caps of this
  PR): PR run 53292517890 (e2e 960 s, E2E step 917 s), dispatch runs 53292544320 (1079 s /
  1039 s) and 53292547476 (1013 s / 966 s). 210 passed each, every engine `PASS`. The two
  dispatch runs are red only on `secret-scan`: on `workflow_dispatch` gitleaks scans the
  whole history and reports 2 existing findings in other cards' evidence (commits 3850f4a,
  35736cf), none in this PR (the PR run's `secret-scan` is green).
- `ci-negative-control.txt` (`nc.sh`): draft PR #300 (head 4a12742 = this PR's first
  commit + `qa-hang.probe.spec.ts.txt` as a spec), run 53292236057. The probe printed
  `globalTimeout=1500000 CI=true`, blocked at 11:42:05, Playwright stopped at 12:06:55
  (`Timed out waiting 1500s`, 10 passed, 206 did not run), the reporter wrote the `::error`
  naming `qa-hang.probe.spec.ts:10` (running for 1491 s), "E2E tests" failed after 1502 s,
  the job failed after 25 min 40 s (cap 35), and `playwright-report` was uploaded
  (artifact 18464372456, zip sha256 f967e278fca08b2c51932cfc72d24f94752e9c73d212e3ad49f028901177da7b)
  with `index.html`, `report.json`, `engine-matrix.json`, `stuck-tests.json` and the stuck
  test's screenshot. `trace.zip` and `video.webm` of the stuck test are **not** in it: as
  seen locally (§4), the orphaned worker writes them after Playwright has exited. (The job
  summary block the reporter also writes was not read back: the REST API does not expose
  job summaries.) Head 54d5203 differs from 1d3d26f only by this evidence folder and a
  `ci.yml` comment, so the caps tested here are the ones of the final head.
- `ci-timeout-probe.txt` (`probe.sh`, workflow `qa-timeout-probe.yml`, same draft PR, run
  53292236104): after a step `timeout-minutes` the step is `failure` and the following
  `if: always()` steps (echo + upload) run; after a job `timeout-minutes` the running step is
  `cancelled` and the `if: always()` step still runs. The 2027-01-02 cancelled attempts
  (§2), cancelled by hand, show no conclusion on their `if: always()` steps.
