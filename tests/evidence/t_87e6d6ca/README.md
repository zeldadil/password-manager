# t_87e6d6ca — vault table: a state change no longer re-renders every row

QA finding on t_a1ee8fa8 (1 000-resource vault, `tests/evidence/t_a1ee8fa8/README.md`,
section "Performance profile"): every VaultPage state change re-rendered the whole table.
At 1 000 rows a keystroke in the search box cost ~40–50 ms, a sidebar tag click waited
~200–230 ms before its request left, and the 300 ms search debounce fired 339–554 ms after
the last key. Architect's acceptance criterion: the search budget of
`tests/e2e/web/performance-large.spec.ts` goes back to **100 ms median** (QA-002e) and holds
on the 3 engines. No new dependency (ADR-013).

**Architect decision after the CI runs (on the card):** the budget is set to **150 ms**, not
100 ms. The worst CI run median on this branch is 94 ms (Firefox, run 1 below): a 100 ms budget
would leave a 6 % margin, i.e. a flaky test. 150 ms is ≈ 1.6 × that figure and still tighter
than the 200 ms before. **No list virtualization in V1**, and no follow-up card for it.

## What changed (`apps/web/src/pages/`)

| Cause (profile) | Fix |
|---|---|
| The table markup lived in `VaultPage`, so the search input state (`setSearchInput`), the `Searching…` flag and every query-key change re-rendered 1 000 rows. | `VaultTable.tsx`: the table is its own `memo` component; `VaultPage` passes only stable props (`rows` = the memoized overlay, `useCallback` name lookups, `setDetailId`). A keystroke re-renders `VaultPage` only. |
| A changed row, an optimistic edit or the tag/folder names arriving re-rendered every row. | `VaultRow` is `memo`ized on props that keep their identity while the row's own data is unchanged: the row object from the query cache (TanStack structural sharing; `overlayRow` returns the row itself when no edit is pending), and the folder / tag lookups **only when the row has a folder / tags** (`undefined` otherwise). |
| Each row held two router `<Link>`s. A `<Link>` reads the router location, so a tag click (a URL change) re-rendered 2 000 of them even under memoized rows. | Row links are plain `<a href>`. One click handler on `<tbody>` does what `<Link>` does: a plain left click → `navigate()` (no page load); a Ctrl/Meta/Shift/Alt or middle-button click is left to the browser (new tab / window). Same `href`, same markup, same accessible names. |
| A new result set (1 000 → 3 rows) removed the old rows one `removeChild` at a time. | `<tbody key={listKey}>`: a new list (another term or tag) replaces the body in one removal. `listKey` follows the rows **shown** (`isPlaceholderData` keeps the previous key while the next list loads), so the body is not swapped before the new rows arrive; a refresh of the same list updates rows in place. |

`vaultColumns()` moved to `vaultColumns.ts` (re-exported from `VaultPage`, as before).

Not changed: the 11 sequential list pages on load (`listAllPages`, no total in the API
body). The vault-load budget (2 000 ms) holds with margin; parallel/speculative page reads
would add requests on every small vault and change the exact request traces the
integration specs assert, so they are left out (candidate follow-up if a larger vault is
targeted, ideally with an API total or a larger `per_page`).

## Tests

- `apps/web/src/pages/VaultPage.renderCost.test.tsx` (18 tests, real route table + fake API
  that can hold answers back). Row renders are counted through `monogram()` (called once
  per row render), table renders through `vaultColumns()` (once per table render), and any
  component rendered under `<tbody>` through the React DevTools commit hook (catches a
  `<Link>`-style context re-render under a memoized row). Pinned: no row and no table
  render on a keystroke; no row render while a search / tag filter is in flight; a refresh
  re-renders only the changed row and keeps the body; an optimistic edit re-renders only
  the edited row (and marks it `aria-busy`); tag / folder names arriving re-render only
  the rows that have tags / a folder; a new list swaps the whole body (no per-row
  `removeChild`); plain anchors: `href`, in-app navigation on click and Enter, modified /
  middle clicks left to the browser, `preventDefault` on a plain click.
- `tests/e2e/web/performance-large.spec.ts`: `SEARCH_BUDGET_MS` 200 → **150** (architect
  decision; the CI runs below were made at 100 ms, so they also hold at 150). The only code
  change to the spec; its comments and `tests/e2e/web/README.md` give the reason.

### Mutation check — `mutate.cjs` → `mutation-results.txt`

18 mutants, **18 killed** (0 survived, 0 invalid). Rows / table not memoized, unstable
`onView` / `rows` props, lookups passed to every row, no body key, list key following the
request, modifier / middle clicks taken over, no `preventDefault`, no navigation, and the
markup moved from `VaultPage` (tags loading, `aria-busy`, View, folder name).
Run from the repo root: `node tests/evidence/t_87e6d6ca/mutate.cjs`.

## Performance, before / after (local, qa host)

Interleaved A/B, same ports and host, `performance-large.spec.ts` + QA's scaling probe
(`tests/evidence/t_a1ee8fa8/qa-scaling.probe.spec.ts`, copied into `tests/e2e/web/` for the
run and not committed), Chromium + Firefox, 2 rounds: A = master `152641f`, B = this
branch (final code). The host is shared with other agents and noisy (round 6 of master
failed the vault-load budget on both engines). Raw lines: `local-ab-rounds-5-6.txt`;
medians: `local-ab-summary.txt` (`summarize.cjs`).

QA scaling probe, Chromium, N = 1 000 (3 tag clicks, 8 keystrokes per run):

| | master (A5, A6) | branch (B5, B6) |
|---|---|---|
| tag click → `filter[tag]` fetch() | 328 / 232 / 214 / 321 / 277 / 222 ms | **16.5 / 18.6 / 25.3 / 15.2 / 101.1 / 102.6 ms** |
| keystroke → next frame | 39–83 ms | **6–20 ms** (≈ the N = 100 figure, 5–8 ms) |

`performance-large.spec.ts` medians of 7 samples (ms):

| | master A5 / A6 | branch B5 / B6 |
|---|---|---|
| search, Chromium (debounce window) | 78.5 / 106 (441 / 484) | 45.7 / 98.9 (312 / 313) |
| search, Firefox (debounce window) | 109 / 147 (458 / 494) | 139 / 96 (305 / 315) |
| tag filter, Chromium (click → fetch) | 448 / 593 (280 / 399) | 298.5 / 390 (24 / 62) |
| tag filter, Firefox (click → fetch) | 478 / 688 (289 / 399) | 375 / 274 (73 / 68) |

Reading: the debounce now fires on time (≈ 305–315 ms for a 300 ms debounce, was 440–530
ms) and a tag click sends its request at once, so the user-visible latencies drop by
100–300 ms. The search budget itself (fetch() → painted frame, the debounce excluded) is
dominated on this host by Firefox's cost of removing the 1 000-row body plus host noise:
local Firefox medians stay around 100 ms on both sides. A full local E2E run
(chromium + firefox, 134 tests) gave large-search medians 45.5 ms (Chromium) and 95 ms
(Firefox). The CI runs (3 engines) are the gate for the search budget: see the CI section
below.

## CI (made at a 100 ms budget, branch head `f4e2197`, workflow_dispatch)

Raw QA-PERF lines: `ci-run1-53331904769-qa-perf.jsonl`, `ci-run2-53335134872-qa-perf.jsonl`;
medians: `node tests/evidence/t_87e6d6ca/cisum.cjs <file>`. Both runs green on the 3 engines
(per-engine verdict PASS, 0 unexpected, 0 flaky). The two runs landed on runners of very
different speed (vault load ~1 000 ms vs ~600 ms on the same code), so compare engines
within a run, and the master figures of t_a1ee8fa8 (`dispersion-per-run.txt`) only roughly.

| median of 7 (ms) | Chromium | Firefox | WebKit | master CI, t_a1ee8fa8 (3 runs) |
|---|---|---|---|---|
| search, run 1 | 72.4 | 94 | 81 | Chromium 35–66, Firefox 86–89, WebKit 51–71 |
| search, run 2 | 39 | 39 | 46 | |
| search debounce window, runs 1 / 2 | 321 / 302 | 326 / 320 | 320 / 302 | 359–448 |
| tag filter, runs 1 / 2 | 281 / 199 | 317 / 230 | 276 / 174 | 338–496 |
| tag click → fetch(), runs 1 / 2 | 88 / 9 | 69 / 44 | 8 / 6 | 187–274 |

**What this shows, and what it does not.** The render cost that grew with the row count is
gone from the keystroke and the tag click: the debounce fires on time and the tag request
leaves at once, on every engine. The spec's `searchMs` (fetch() → painted frame) is **not**
lowered by this change in a way the CI noise can show: after the answer, the browser still
has to tear down the 1 000-row body, which is linear in the row count. The 100 ms budget
held in both runs, but on the slower runner Firefox sat at 94 ms (samples bimodal,
57–58 ms or 94–99 ms), i.e. the same thin margin QA measured on master. Only removing most
rows from the DOM (list virtualization, or deferring the old body's teardown past the first
paint) would lower that figure. The architect decided against both in V1 and set the budget
to 150 ms instead (see the top of this file).

## Lanes run locally

`apps/web`: typecheck, lint (3 pre-existing warnings; the `VaultPage` one is the same
`vaultColumns` export as on master), `pnpm test` 83 files / 1 279 tests (tree merged with
master `d2bf0a4`), `test:integration` 50, `test:a11y` 90; root `test:integration:web`
47; Playwright web-chromium + web-firefox full suite 131 passed, 3 skipped (engine
limitations already registered); `scan:test-data` 0 findings; gitleaks on the branch 0;
`docker build --target build` OK. WebKit cannot launch on this host: CI covers it.
