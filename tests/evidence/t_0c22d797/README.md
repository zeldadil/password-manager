# QA-002d — browser-level a11y (axe incl. `color-contrast` + `target-size`) and visual regression

Card `t_0c22d797` (split from QA-002 `t_6fabf929`, card 4/5). PR #220, branch
`qa/t_0c22d797-browser-a11y-visual`. Author: qa. This is the author's self-check, not the
independent sign-off.

## Starting point, re-checked on `origin/master`

On `master` at the start of this card, `git grep -n "color-contrast\|target-size"` found the
two rule names in exactly one file, `apps/web/src/a11y/axe.ts`, which lists them in
`JSDOM_UNAVAILABLE_RULES` to **disable** them in the jsdom sweep. No browser-level axe run
existed. The finding F2 from the FE-001k review (`t_cdd23d35`) still held.

## Acceptance criteria → evidence

| # | Criterion | Where it is met | Evidence |
|---|---|---|---|
| 1 | axe against the **built** app, on the FE-001k routes | `tests/e2e/web/a11y-axe.spec.ts` + `support/axe.ts`, `@axe-core/playwright` 4.14.1 (axe-core 4.14.1), against the existing webServer (`vite build` + `vite preview`). FE-001k graded 8 screens + 2 guards; the route table now declares 11 screens + 2 guards, and **all 13** are graded. The case list is tied to `apps/web/src/routes.tsx` in both directions, so a new route fails the spec until it is graded. | `ci-pr220-f5ad4c8.txt` (27 graded states × 3 engines = 81 `A11Y` lines) |
| 2 | `violations == []` on the full default set, **incl. `color-contrast` and `target-size`** | Default set with nothing disabled, plus `target-size`. axe 4.14 leaves `target-size` **out** of its default run: measured, it is absent from every result bucket unless enabled. The harness reads axe's registry in the page and fails if any rule enabled by default did not run. Both rules must be in `passes` with ≥ 1 node. `incomplete == []` is required too. | CI green on all 3 engines: `ci-pr220-f5ad4c8.txt`. Local Chromium + Firefox: `local-run-final-chromium-firefox.txt` (54 states, all clean) |
| 3 | Per-route counters (`violations`, `incomplete`) + a deliberate mutation that must fail | One `A11Y …` line per state (violations, incomplete, passes, node counts per rule, pinned findings, mutation results) and an `a11y-routes.json` attachment per test. On **every** state, two in-page mutations run through the same builder: (a) the app's `--foreground` token is pushed near the background and must fail `color-contrast` on real elements, (b) two adjacent 12 px buttons must fail `target-size`. Source-level mutations of the real stylesheets come on top (below). | `A11Y` lines in both files above; `source-mutations/summary.txt`; `ci-negative-control-pr222.txt` |
| 4 | Visual regression of vault, forms and modals, **committed** baselines | `tests/e2e/web/visual.spec.ts`, 11 screens × 3 engines = 33 PNGs in `tests/e2e/web/visual.spec.ts-snapshots/`, all rendered **on the CI engine** by `.github/workflows/visual-baselines.yml`. `updateSnapshots: 'none'`: a missing or different PNG fails, and nothing is written on the fly. | CI green: `ci-pr220-f5ad4c8.txt`. Determinism and mutations: below |

## Source-level mutations (real app code, one at a time)

Run with `run-source-mutations.sh` on `9b1d012` (`web-chromium`). Summary in
`source-mutations/summary.txt`, the exact diffs in `source-mutations/*.diff`.

| Case | Change | a11y spec | visual spec |
|---|---|---|---|
| control | none | pass | pass |
| MS1 | dark `--muted-foreground` `#7d8590` → `#4d545c` (≈5.1:1 → ≈2.5:1) | **FAIL** `color-contrast` (sidebar headings, `.vault-count`, table headers, labels, detail-modal `dt`…) | **FAIL** 7 screens (367–2612 px) |
| MS2 | header Lock / Account buttons 14 px wide, 9 px text, no gap | **FAIL** `target-size` on `.app-header__lock` and `.app-header__user-toggle`, dark + light | **FAIL** 8 screens |
| MS3 | layout only: `.vault-page { padding-top: 24px }` | pass (no a11y impact, as expected) | **FAIL** vault-dark / light, modal |
| MS4 | WebKit pin re-targeted at Chromium, where the node does not violate | **FAIL** "known violation … no longer reported" (10 toggle states + 1 generator state) | n/a |

The CI negative control is draft PR #222 (`64c4336`, MS1 + MS2 on the PR head, closed
without merging). Run 52785643723: all three engines red on both a11y tests (dark:
`color-contrast` + `target-size`; light: `target-size`) and on the visual test.
Condensed in `ci-negative-control-pr222.txt`. The counts in its "findings" section are
occurrences in the log (Playwright prints each error more than once), not distinct states.

Two weak mutations were found and fixed along the way:

- **Visual threshold.** At Playwright's default per-pixel threshold of 0.2, MS1 left every
  screenshot "equal" (pixelmatch YIQ distance ≈ 0.19 for that shift). The threshold is now
  0.05 and MS1 fails 7 screens.
- **First target-size mutation.** The first version (buttons ~25 px wide, 2 px gap) was
  correctly **passed** by axe through the WCAG 2.5.8 spacing exception (run 52781919320).
  The final version leaves no spacing.

## Visual determinism

Four CI renders of the baselines (`visual-baselines/t_0c22d797` runs 52778903207 @ `4f1243a`,
52779901710 @ `83aa407`, 52784115656 @ `a246d98`, 52789670652 @ `9907cd5`):

- Firefox and WebKit are byte-identical across runs of the same spec revision (`4f1243a` = `83aa407`, `a246d98` = `9907cd5`; Firefox changed once on purpose at `a246d98` when `:visited` was switched off).
- Chromium differs by 1–2 pixels with a channel delta ≤ 3 (`pixel-diff.mjs`) on a few screens.
- The 9907cd5 render is byte-identical to the committed a246d98 set, all 33 PNGs.

Two sources of instability were found on CI and fixed:

- **Firefox `:visited`.** Firefox shares `:visited` history across the contexts of one browser.
  The full run showed links visited by earlier specs in the visited colour (run 52781759310,
  `form-login`, 383 px). Reproduced locally: `vault.spec` followed by `visual.spec` fails
  `form-login` with 438 px. Visited styling is now off for the visual file.
- **Chromium raster noise.** Chromium had a 1 px difference on 3 screens (run 52785539528).
  The fix is a 10 px budget per screenshot. The smallest real change measured above is 367 px.

## Findings (owned elsewhere, not fixed here)

- **`t_2a31a1f1` (frontend, triage): real WCAG 1.4.3 failures in WebKit, dark theme.**
  - The header theme toggle (`.app-header__theme-toggle`) has no CSS rule, so WebKit draws its
    default dark-scheme button.
  - The generator's "Regenerate" button (`.generator-actions > button:nth-child(1)`) has the
    same cause: #ffffff on #c0c0c0, 1.81:1.
  - Both are pinned in `KNOWN_VIOLATIONS` (`support/axe.ts`), scoped to engine + theme + rule +
    target. The pin **requires** the finding to be present, so the fixing PR must remove the
    entries (MS4 proves this).
  - No rule was disabled.
- **`t_86bf8a0d` (backend): `GET /api/v1/resources` had no `ORDER BY`.** SQLite served it
  through `uq_resources_vault_secret_iv`, so the vault list followed the random secret IVs
  (`probe-list-query-plan.sh` → `probe-list-query-plan.txt`, measured on the pre-fix schema
  and code). Until the fix, the visual spec sorted the list response by name. Backend fixed it
  while this card was in progress (`f33ef63`, name `COLLATE NOCASE`, then id). The branch
  merged that commit, the sorting helper was removed, and the visual spec now **asserts** the
  order Alpha, Bravo, Charlie coming from the API.

## Not done / limits

- WebKit does not launch on the QA host (missing system libraries), so every WebKit result
  comes from CI.
- The folder create/rename dialog (`FolderNameDialog`) is not reachable on master: the sidebar
  shows no folders (scope gap `t_f584f2cc`). It is neither graded nor screenshotted. The
  resource detail modal is.
- Firefox renders on the QA host differ from CI by a few hundred anti-aliased pixels on some
  screens at threshold 0.05 (Chromium matched). Visual results are judged on CI only, as the
  README says.

## Files

- `probe-list-query-plan.sh` / `.txt`: query plan of the vault list.
- `run-source-mutations.sh`, `source-mutations/`: source-level mutation runner and its output.
- `pixel-diff.mjs`: pixel diff of two PNG sets (determinism check).
- `summarize-ci-log.sh`: condenses a CI e2e job log. `ci-pr220-f5ad4c8.txt` and
  `ci-negative-control-pr222.txt` are its output; each records the sha256 of the full job log
  it was built from.
- `local-run-final-chromium-firefox.txt`: local run of both specs on the final branch (master `f33ef63` merged, ordering helper removed), `web-chromium` + `web-firefox`, 12/12, 54 states clean.
