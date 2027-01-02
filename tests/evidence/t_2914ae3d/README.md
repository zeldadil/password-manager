# t_2914ae3d — the import screen no longer keeps the decoded CSV in memory (ADR-014 §5.4)

QA finding on t_9bf1a659 (PR #297, import screen t_810a63ad): after an import, the report
screen still had **the whole decoded CSV** (every password and note in clear) reachable in
the renderer heap, until the user left `/import`.

## Root cause

`readCsvRecords` returns every cell as `text.slice(…)` of the decoded file. V8 represents
a slice of 13 characters or more as a *sliced string*: a view holding a pointer to its
parent, the whole file text. The import screen keeps some of those cells after the run:

- `preview.rows[i].name / username / uri` (`previewRows`) — captured by the report's
  render closures (QA retainer chain: `<button> onClick` → render context →
  `preview.rows[439].name` → `(sliced string)` → parent = the file);
- the failed entries kept for "Retry" (`retryRef`, `FailedLine.name`) — one failed entry
  pinned the whole file, not only its own password.

## Fix

`apps/web/src/import/browserCsv.ts`: `mapRow` returns an independent copy of every field
(`detachString` = `JSON.parse(JSON.stringify(s))`; lossless for any string, lone
surrogates included, unlike a UTF-8 round trip). The decoded text is garbage as soon as
parsing ends; whatever the screen keeps afterwards (preview rows, report, failed entries)
holds only its own value. Done in the parser rather than in `previewRows` so that every
consumer — preview, report, Retry — is covered by one rule, and the file text is released
at the earliest point (end of parsing), not at the end of the run.

QA's spike S1 (`setPreview(null)` on the report) was not enough (an older render still
held the rows); spike S2 (flat copies in `previewRows`) fixed the report but not Retry.

## Tests

- `tests/e2e/web/import-memory.spec.ts` (web-chromium; skipped on web-firefox / web-webkit
  with an `engine-limitation` annotation, register D5 in `tests/e2e/README.md`: CDP
  `HeapProfiler` is Chromium-only). Per-run marker in every password and note; two forced
  GCs; full heap snapshot searched for the marker. Non-vacuity in every snapshot: > 1 MB
  and contains an app string.
  1. Chrome, 60 rows, no failure — preview: marker found (positive control); report:
     **0** (AC 1).
  2. Chrome (a note with a line break on every row → quoted fields) and Firefox (every
     field quoted), 30 rows, 2 creates refused (500) — report: failed rows' marker found
     (kept for Retry, positive control), imported rows' marker **0** (AC 2); after a
     successful Retry: **0**.
  Every displayed test value is ≥ 13 characters: V8 copies shorter slices, so short
  values hide a missing copy (first run of M2 survived with `user<i>` usernames).
- `apps/web/src/import/browserCsv.test.ts` — `detachString` keeps every value exactly
  (empty, controls, pairs, lone surrogates, JSON-looking text) and parsed rows are
  unchanged for both formats. Sharing memory is not observable from JS: the E2E pins it.

## Negative controls (AC 3)

`node tests/evidence/t_2914ae3d/mutate.cjs` — applies each mutant, rebuilds the app
(Playwright webServer runs `vite build`), runs the spec, restores the file. KILLED only
when a test fails **on a heap assertion** (message recorded). Result in
`mutation-results.txt`: BASE 3/3 green; **9/9 killed**.

| Mutant | Killed by |
|---|---|
| M0 the revert: `detachString` is the identity (= master behaviour) | all 3 |
| M1 name not copied (QA's retainer chain) | Chrome ×2 (Firefox names come from `new URL().hostname`: fresh strings, equivalent there) |
| M2 username not copied | all 3 |
| M3 uri not copied | all 3 |
| M4 password not copied | both failure tests (no-failure: passwords are dropped with the plan, equivalent there) |
| M5 note not copied | Chrome failure test (only Chrome has notes) |
| M6 every entry kept for Retry | all 3 |
| M7 plan not dropped on the report | all 3 |
| M8 a preview row keeps its plan row | all 3 |

## Reproduce

```
pnpm install --frozen-lockfile
E2E_API_PORT=3372 E2E_CLOCK_PORT=3373 E2E_WEB_PORT=4372 \
  npx playwright test tests/e2e/web/import-memory.spec.ts --project=web-chromium
node tests/evidence/t_2914ae3d/mutate.cjs        # ~6 min, rewrites mutation-results.txt
```
