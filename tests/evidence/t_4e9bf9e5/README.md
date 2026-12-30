# t_4e9bf9e5 — engine matrix: M5, not M4, when another engine is missing

QA-002c follow-up. Defect found by architect during the review of PR #217 (t_c3b98d8e).

## Defect

`scripts/qa/e2e-engine-matrix.mjs` took the M5 "skipped on every engine" path only when
`present.length === required.size`. When one engine of a family is absent from the report
(e.g. every `web-webkit` test missing), the test that is skipped on all *present* engines
(`web/tags.spec.ts › filter the vault by tag (t_f584f2cc)`, fixme) fell into the per-engine
M4 loop: `web-chromium` and `web-firefox` were reported `FAIL (M4_ENGINE_SKIP)` with an empty
"runs on" list, although both are healthy. Fails safe (the job was already red through
M1/M2 on `web-webkit`), only the attribution was wrong.

## Fix

M5 now applies when the test is skipped on every engine **where it exists**
(`skippedEngines.length === present.length`). An absent engine is still named by M2 (and M1
when it ran nothing) and by nothing else. A skip on only some of the present engines is
still M4. The M5 detail now lists the engines it was judged on. `tests/e2e/README.md` rule
table updated to match.

## Self-test cases added (C15)

| Case | Expected |
|---|---|
| `web-webkit` absent + test skipped with a card id on `web-chromium`/`web-firefox` | `web-webkit` FAIL, others PASS (AC2) |
| same scenario | `web-webkit` named only by `M1_PROJECT_MISSING` + `M2_TEST_SET_DIVERGES` (AC1) |
| same scenario, single-spec report shape | same verdicts |
| engine present, this one test missing on `web-webkit`, skipped with card id elsewhere | M2 on `web-webkit` only |
| anti-degradation: `web-webkit` absent + skipped on the present engines **without** card id | M5 (not M4) on `web-chromium`/`web-firefox` |
| anti-degradation: `web-webkit` absent + skipped on `web-chromium` only | still M4 on `web-chromium`, `web-firefox` PASS |

## Evidence

- `reproduce-transcript.txt` — output of `reproduce.sh` (paths of the work dir replaced by
  `$W`). A/B of the checker at the branch point `03dc6de` (sha256 `328fb87c…`, "before") and
  the fixed checker ("after") over:
  - the real `report.json` of CI run 52770570205 (artifact `playwright-report`, sha256
    `6527795ca1156b940d5e9b85314d0d4e6fd1b7d81875fca3d19841c7c5782e2f`) with the 33
    `web-webkit` tests removed: before = 3 FAIL (`web-chromium`/`web-firefox` M4,
    `web-webkit` M1/M2); after = 1 FAIL (`web-webkit` M1/M2 only);
  - the same report unmodified: PASS (6 projects) on both sides (no regression on real data);
  - the self-test with C15: before = 32 passed, 5 failed (RED; the M4 anti-degradation case
    already passes); after = 37 passed, 0 failed.
- `selftest.txt` — full self-test output on the fixed checker (37/37).
- `drop-project.mjs` — removes one project's tests from a report (the repro input).
