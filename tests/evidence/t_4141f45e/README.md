# t_4141f45e — e2e per-engine job matrix, Playwright image pinned by digest, no apt

Card: `t_4141f45e` (qa, follow-up of `t_cc151ab5`). PR: #309. Negative control: draft
PR #310 (closed without merge). Decisions applied: architect's triage comment on the card
(aggregator named exactly `e2e`, image pinned by sha256 digest with the version aligned on
`@playwright/test` and an update comment in `ci.yml`, timeouts re-derived on ≥ 3 green runs,
one CI negative control).

Every number below comes from the GitHub API or from the job logs; `collect.sh` regenerates
the files of this folder (section 10).

## 1. What changed

- `ci.yml`: the single `e2e` job becomes `e2e-engine (chromium|firefox|webkit)`
  (`fail-fast: false`), each running
  `playwright test --project=<engine> --project=web-<engine>` with its own API + web stack,
  so `workers: 1` and the shared server clock are unchanged inside each job. Each engine job
  uploads `blob-report-<engine>` and `playwright-report-<engine>`.
- `e2e` (the required check, same name) `needs: e2e-engine`, runs with `if: !cancelled()`,
  self-tests the matrix checker, merges the three blob reports (`playwright merge-reports`
  → one HTML report + `test-results/report.json`), runs `scripts/qa/e2e-engine-matrix.mjs`
  over all six projects (M1–M7, cross-engine rules included), uploads the merged
  `playwright-report`, and ends with `test "$ENGINE_JOBS" = success` — green only when all
  three engine jobs succeeded (a skipped engine job, e.g. after an `install-lockfile`
  failure, is not `success` either).
- No apt: `playwright install --with-deps` is gone. The workspace is still installed on the
  runner (better-sqlite3 compiles there; the Playwright image has no make/g++ — a job
  `container:` failed on exactly that, `job-container-attempt.txt`, visual-baselines run
  53315989097), then Playwright runs inside the official image through
  `scripts/qa/e2e-in-image.sh` (`docker run`, runner user, explicit env allowlist — no token
  is passed into the container).
- `PLAYWRIGHT_IMAGE` = the official Playwright image (Microsoft Container Registry, path
  `playwright`), tag `v1.63.0-resolute`, digest
  `sha256:b022639ae9197f864040f92eef7b57c6d4b47db2190f77c909d8a5d902dd4b7e`,
  in `ci.yml` and `visual-baselines.yml`, with the update procedure in the `ci.yml` comment.
  `-resolute` (Ubuntu 26.04) and not `-noble` as the card suggested: it must match the
  runner's Ubuntu so the runner-built native modules find the same glibc.
- Guard `scripts/qa/check-playwright-image.mjs` (first step inside the image of every engine
  job): fails when the image tag ≠ `@playwright/test`, when the two workflows pin different
  images, when a browser build Playwright expects is missing, or when the fonts below are not
  in effect.
- Fonts: in the image, fontconfig resolves `sans-serif`/`system-ui` to a single-face CJK
  font (every weight rendered alike, the visual baselines would not see a lost
  `font-weight`). `tests/e2e/support/fontconfig/fonts.conf` puts Liberation Sans/Serif/Mono
  (with Bold faces) first, `binding="same"` so WebKit does not take a strong sans alias for
  the mono stack.
- The 60 visual baselines are re-rendered in the same image (visual-baselines run
  53319770033, commit 0755fa6).
- Timeouts re-derived (section 6).

## 2. Required check and branch protection

`gh api repos/zeldadil/password-manager/branches/master/protection` (read 2027-01-02):
required contexts `install-lockfile`, `lint-typecheck`, `unit`, `integration`, `e2e`,
`dependency-audit`, `secret-scan`, `build`. The aggregator keeps the name `e2e`, so the
protection and the sign-off gate's R10 list (read from the protection) are unchanged; the
`e2e-engine (…)` jobs are not required on their own, `e2e` carries their result.

## 3. Wall time — 3 green runs (`green-runs.tsv`, `stats.txt`)

All three on head 0755fa6 (the code of this PR before the timeout commit and the master
merge): 53320103470 (pull_request), 53321161240 and 53322302823 (workflow_dispatch on the
PR branch).

| Run | e2e check wall (first engine start → `e2e` end) | chromium / firefox / webkit "E2E tests" step | image pull | `e2e` aggregator job |
|---|---|---|---|---|
| 53320103470 | 452 s | 266 / 305 / 362 s | 17–18 s | 26 s |
| 53321161240 | 501 s | 321 / 393 / 444 s | 15–18 s | 15 s |
| 53322302823 | 479 s | 279 / 363 / 407 s | 20–23 s | 19 s |

Reference, old single `e2e` job on the 10 last green master runs (`old-e2e-reference.tsv`):
job 771–1200 s (median 1051.5 s), "E2E tests" step 732–1160 s, browser install 19–59 s.

**Result: median 479 s (8.0 min) against 1051.5 s (17.5 min), 2.2x faster.** The card
hoped for ~6 min; the measured check is 7.5–8.4 min. The slowest engine (webkit) alone
takes 362–444 s of tests in its own job, more than its 323 s share of the single job
(`t_cc151ab5` §3), plus ~40 s of job setup and the ~20 s aggregator after it. Not chased
further here: it is runner-to-runner variance on one engine, and the target of the card was
the serial sum.

## 4. Same tests on the same engines (`test-set-compare*.txt`, `verify-test-set.sh`)

`verify-test-set.sh <before> <after>` downloads the merged `playwright-report` artifact of
both runs and compares the (project, file, describe path, title) sets of
`test-results/report.json`, then the per-engine verdict table of `engine-matrix.json`.
Before = master run 53312337889 (152641f, the merge base of the measurement head, old single
job). After = each of the three green runs:

- 222 tests each side, per project chromium 10 / firefox 10 / webkit 10 / web-chromium 64 /
  web-firefox 64 / web-webkit 64, all `expected`; 0 only-before, 0 only-after:
  **SAME TEST SET** (3/3).
- Per-engine verdict: all six projects `PASS` with identical totals/passed/xfail/skipped:
  **PER-ENGINE VERDICTS IDENTICAL** (3/3).

The merge of master (be718d5) brings one new spec from master (`web/import-memory.spec.ts`,
t_2914ae3d), so the final head has more tests than 222; its comparison is made against the
master run of the same tip and recorded on the card, not here.

## 5. Negative control — one engine fails → `e2e` fails (PR #310)

Head a12f2f7 = 0755fa6 + one smoke assertion inverted on Firefox only
(`tests/e2e/smoke.spec.ts`, marked `NEGATIVE CONTROL`). Run 53320118611
(`other-runs.tsv`, `job-logs.txt`):

- `e2e-engine (firefox)` failure (its "E2E tests" step failed), chromium and webkit success;
- `e2e` **failure**: merged matrix `FAIL firefox: 10 tests, 9 passed, … 1 unexpected —
  M3_UNEXPECTED` (only `firefox`), step "Every engine job succeeded" prints
  `e2e-engine (chromium, firefox, webkit): failure` and fails.

An earlier attempt of the same control (run 53318932050, head c2c5a6b on 8e0cd70) is not
used as the control: web-webkit also failed there on the visual diff of the first section 8
item. PR #310 was closed without merge; both commits stay reachable through
`refs/pull/310/head` history.

## 6. Timeouts re-derived (`ci.yml`, `playwright.config.ts`)

From the measured per-engine runs (the three green ones plus the three red development runs
of `other-runs.tsv`, which ran the full suite):

| Cap | Before (t_cc151ab5) | Now | Measured | Reason |
|---|---|---|---|---|
| Playwright `globalTimeout` (CI) | 25 min | 15 min | "E2E tests" 239–448 s per engine | ~2x the slowest; per-engine time varies more between runners than the old sum |
| "E2E tests" step `timeout-minutes` | 27 | 17 | — | backstop if Playwright cannot exit after its global timeout |
| image pull step | (install step) 5 | 3 | 15–23 s | a registry outage fails fast |
| engine job `timeout-minutes` | 35 | 25 | 282–484 s | ≥ setup ~1 + pull 3 + image check ~1 + E2E 17 + uploads ~1 = 23, so the uploads fit |
| `e2e` aggregator `timeout-minutes` | — | 10 | 14–26 s | room for a cold `pnpm install` |

The behaviour of the caps (a stuck test ends on `globalTimeout` with reports uploaded, the
stuck-test reporter names it) is unchanged from t_cc151ab5 and was probed there (draft
PR #300); only the values moved.

## 7. Image pin and guard

- Digest re-read from the registry: a `curl -sI` with
  `Accept: application/vnd.oci.image.index.v1+json` on the manifest URL of tag
  `v1.63.0-resolute` (the command is in the `ci.yml` comment, step 1 of the update procedure)
  → `docker-content-digest: sha256:b022639ae9197f864040f92eef7b57c6d4b47db2190f77c909d8a5d902dd4b7e`,
  equal to the pin; `package.json` has `"@playwright/test": "1.63.0"`.
- Every engine job log (18 of 18 in `job-logs.txt`) shows `Status: Downloaded newer image
  for <registry>/playwright@sha256:b022639a…` and `PASS pinned image, browser builds of
  @playwright/test 1.63.0 for <engine>, and fonts are as expected`.
- `check-image-local.txt`: the guard run locally in the pinned image, once as in CI (PASS,
  rc 0) and twice as negatives: without `fonts.conf` (3 `MISSING font` lines, rc 1) and with
  a wrong tag `v1.62.0` (3 pin `FAIL` lines, rc 1).
- `fonts-probe-excerpt.txt` (`fonts-probe.mjs.txt`): with `fonts.conf`, the mono stack has
  the same widths in the three engines and weight 600 is wider than regular (bold face in
  use). Only the three result lines of that local probe are kept; the rest of the file was
  a later guard run, superseded by `check-image-local.txt`.

## 8. Development runs that were red (`other-runs.tsv`)

- 53318379009 (8e0cd70): web-webkit `visual.spec.ts` — `form-tags.png` 84 pixels different.
  WebKit took a strong sans alias for the monospace stack; fixed by `binding="same"` in
  `fonts.conf` (396bcf5) and baselines re-rendered (0755fa6).
- 53318932050 (c2c5a6b): first negative-control attempt, see section 5.
- 53320118611 (a12f2f7): the negative control of section 5 (red on purpose).

## 9. Visual baselines (`baseline-diff-vs-master.txt`)

`scripts/baseline-diff.py`-style table of the 60 PNGs, old (master) vs new: changed pixels
0.6–5.6 %, bounding boxes on text areas. Reviewed as font family/metrics only (DejaVu →
Liberation; bold stays bold; some cells no longer wrap, so a row is shorter) — same
elements, texts and colours. The montages themselves are not committed.

## 10. Reproduce

From the repository root, with `gh`, `jq`, `python3`:

```sh
bash tests/evidence/t_4141f45e/durations.sh 53320103470 53321161240 53322302823
bash tests/evidence/t_4141f45e/old-e2e-reference.sh 10
python3 tests/evidence/t_4141f45e/stats.py
bash tests/evidence/t_4141f45e/verify-test-set.sh 53312337889 53320103470
```

`collect.sh` runs all of them and re-extracts the job-log lines. Artifacts (reports) expire
after 14 days; the logs and the API durations stay readable longer.
