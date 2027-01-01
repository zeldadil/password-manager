# Evidence — t_a1ee8fa8: performance on a 1 000-resource vault

Card: QA, phase 3 hardening. Spec: `tests/e2e/web/performance-large.spec.ts`. PR #275.

## What was measured

All timings come from the page clock (`tests/e2e/web/support/perf.ts` plus a click recorder in the
spec). The vault holds 1 000 synthetic resources with real ADR-010 encrypted secrets, 10 folders,
20 background tags and 1 tag per sample (125 resources each).

- **Vault load**: end of `POST /auth/unlock` → first painted frame with all 1 000 rows and their
  folder and tag names resolved. It includes 11 sequential `GET /api/v1/resources` pages
  (`LIST_PER_PAGE = 100`, the 11th is empty).
- **Search**: the debounced `fetch()` call → matching rows (2–5) painted. This is the QA-002e
  definition (option A on `t_c02b7770`).
- **Tag filter**: click on the sidebar tag → the 125 tagged rows and the count painted (2 list pages).

## Sources

| Source | Runs | Samples per engine and metric | Budgets in force during the run |
|---|---|---|---|
| CI run 53142298790, job 164562690305 (head `adc2795`) | 1 | 7 | provisional: load 2000 every sample, search 200, tag 500 |
| CI run 53144362043, job 164569296958 (head `2998840`) | 1 | 7 | same |
| CI run 53146397603, job 164575617544 (head `827e859`, empty commit) | 1 | 7 | same |
| local run 1 (qa host, Chromium + Firefox) | 1 | 5 | same |
| local run 2 | 1 | 5 | same |
| local run 3 | 1 | 7 | load 3000 every sample, search 200, tag 1000 |
| CI run 53149447038, job 164585164022 (head `e00cb84`) | 1 | 7 | the frozen budgets (A1/A2/A3); confirmation run, not in the dispersion tables |

All 3 CI runs passed the `e2e` job on all 3 engines. WebKit cannot be launched on the qa host, so
it has CI figures only. The budgets in force do not affect the measurements: the numbers are
reported before any assertion runs.

- `ci-qa-perf-lines.txt` holds the `QA-PERF` lines and the result lines of the 3 CI job logs. Each
  block header gives the sha256 of the full log (fetched with
  `gh api repos/zeldadil/password-manager/actions/jobs/<id>/logs`).
- `local-qa-perf-lines.txt` holds the same lines for the 3 local runs.
- `ci-run4-frozen-budgets.txt` holds the `QA-PERF` and result lines of CI run 53149447038, the
  first run with the constants set to the budgets that were then frozen: 12 large-vault tests
  passed, 0 failed, on the 3 engines. Medians (Chromium / Firefox / WebKit): vault load 841.5 / 601 /
  753 ms, search 39.4 / 53 / 55 ms, tag filter 326.4 / 355 / 332 ms.
- `dispersion.txt` is `node dispersion.mjs CI=ci-qa-perf-lines.txt local=local-qa-perf-lines.txt`.
  Re-running that command on the committed files gives the same table, line for line (checked).
- `dispersion-per-run.txt` is the same table split per run.

## Dispersion (worst engine; full tables in `dispersion.txt`)

| Metric (ms) | CI median (3 engines) | CI worst run median | CI p95 / max | local run medians (max) | local max |
|---|---|---|---|---|---|
| vault load | 909 / 894 / 1097 | 1169 (WebKit) | 1184 (WebKit) / 1368 (Chromium) | 1462 (Chromium) | 9802 (Firefox, host stall) |
| search | 36.2 / 86 / 58 | 89 (Firefox) | 101 / 101 (Firefox) | 116 (Firefox) | 171 (Firefox) |
| tag filter | 338 / 428 / 412 | 496 (Firefox) | 603 / 640 (Firefox) | 527 (Firefox) | 779 (Firefox) |

About the 9802 ms local vault-load sample (local run 3, Firefox, sample 7): the same sample's
`/auth/unlock` round trip took 1276 ms, against 26–33 ms for its six neighbours, and its list
fetch took 3187 ms, against 489–588 ms. The host stalled (it is shared with other agents).
The client did not regress.

## Budgets (AC2 — frozen: architect decision A1, A2 and A3 on `t_a1ee8fa8`, 2027-01-01 14:32)

| Budget | Frozen | Margin over the CI worst run median | Per-sample ceiling | Also asserted |
|---|---|---|---|---|
| Vault load (1 000 rows) | median of 7 < 2000 ms | 1.7× | 5000 ms (3.7× the CI max) | 11 list requests |
| Search | median of 7 < 200 ms | 2.2× | 1000 ms (same as QA-002e) | 1 request per burst |
| Tag filter | median of 7 < 1000 ms | 2.0× | 2000 ms (3.1× the CI max) | 2 list requests |

Options proposed and not chosen (architect decision, same comment):

- **Vault load, every sample < 3000 ms** (the QA-002e style, with no median). The CI margin is 2.2×,
  but the local host stall above would fail it. The median + ceiling form absorbs such a stall.
- **Search < 100 ms** (the same budget as at 100 resources). It holds on CI with a margin of only
  1.1× on Firefox (run medians 86 / 89 / 86), and it fails on Firefox locally in 3 of 3 runs
  (103 / 116 / 104). Keeping it means optimizing the render first (see the profile below).

The search budget returns to 100 ms when the render optimization `t_87e6d6ca` (accepted, frontend,
after the import work) is merged. That criterion is recorded on the optimization card.

## Performance profile (AC3 evidence, Chromium, qa host)

`profile-chromium-scaling-100-vs-1000.txt` comes from `qa-scaling.probe.spec.ts`: the same engine,
host and actions at N = 100 and N = 1 000 resources.

| N | tag click → filter[tag] `fetch()` | keystroke → next frame (8 keys, 40 ms apart) | main thread busy during a tag click |
|---|---|---|---|
| 100 | 38.6 / 14.9 / 18 ms | 5–17 ms | 109–159 ms |
| 1 000 | 231.7 / 196.4 / 216.4 ms | 39–50 ms | 405–493 ms, of which 91–94 ms style/layout/paint |

Between the click and the `fetch()` call, only React and router work runs (the query key changes,
and `VaultPage` re-renders every row with `keepPreviousData` before the query function starts).
That time grows about 10× with 10× the rows. Each keystroke in the search box also re-renders the
1 000-row table (`setSearchInput` lives in `VaultPage`). At 40 ms per keystroke the frames barely
keep up, which delays the 300 ms debounce timer: on CI it fired after 339–554 ms, against about
305 ms at 100 rows. Most of the busy time is script, not layout: 300–390 ms of the 405–493 ms.

`profile-chromium-load-tagfilter.txt` comes from `qa-profile.probe.spec.ts`: a DevTools timeline
of one unlock + vault load and one tag click on 1 000 rows. It lists the long tasks on the renderer
main thread and the times the requests were sent. During the load, the 548 ms task at 166 ms runs
before `/auth/unlock` is sent (at 713 ms). That task is the Argon2id derivation, which is outside the
load budget. The 11 list pages go out one after the other between 779 and 1342 ms. After the last
page, long tasks of 135, 288, 187, 110, 112, 87, 50 and 55 ms (about 1 s in total) render the
1 000 rows. On CI the list pages take 269–518 ms (`listFetchMs`).

These two observations are filed as the optimization card `t_87e6d6ca`, which architect accepted
(frontend, after the import work). Once it is merged, the search budget goes back to 100 ms.

## Reproduce

```sh
# suite spec (3 engines on CI; Chromium + Firefox locally)
E2E_API_PORT=33310 E2E_CLOCK_PORT=33311 E2E_WEB_PORT=43310 \
  pnpm exec playwright test tests/e2e/web/performance-large.spec.ts --project=web-chromium --project=web-firefox
# profile probes: copy into tests/e2e/web/ first (they are not part of the suite)
cp tests/evidence/t_a1ee8fa8/qa-*.probe.spec.ts tests/e2e/web/
QA_PROFILE_OUT=/tmp/chromium pnpm exec playwright test tests/e2e/web/qa-scaling.probe.spec.ts --project=web-chromium
# dispersion tables
node tests/evidence/t_a1ee8fa8/dispersion.mjs CI=tests/evidence/t_a1ee8fa8/ci-qa-perf-lines.txt \
  local=tests/evidence/t_a1ee8fa8/local-qa-perf-lines.txt
```

`QA_PERF_LARGE_SAMPLES` (default 7, at most 8) changes the number of samples per test.
