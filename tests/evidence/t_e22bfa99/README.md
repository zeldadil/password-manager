# t_e22bfa99 — de-flake a11y-axe `/resources/new` (color-contrast `incomplete`, "partially obscured")

Card: `t_e22bfa99`. Flake: master `5b25edf`, CI run
[52843149535](https://github.com/zeldadil/password-manager/actions/runs/52843149535) attempt 1, job `e2e`,
project `web-chromium`, `tests/e2e/web/a11y-axe.spec.ts:97` (authenticated routes, dark): `axe incomplete on
/resources/new [dark]` — `color-contrast` on `label[for="resource-form-r0-folder"]`, `legend`, `.resource-form__tag`,
`.resource-form__cancel`: "background color could not be determined because it's partially obscured by another
element". Attempt 2 of the same run was green with no code change.

## AC 1 — what covered the form

Nothing was drawn over the form. The harness measured and sized the viewport for the **previous screen (Vault)**, then
axe graded the resource form, which had mounted in the meantime and was taller than that viewport. The lower part of
the form sat below the fold of the scrolling `<main>` (`overflow-y: auto`), and axe reports text clipped by a scroll
container as `incomplete` "partially obscured". The "obscuring element" is the `<main>` scroll container.

Read from the failed attempt's Playwright trace (artifact `playwright-report` id 18278614030, `trace.zip` sha256
`27176b2aea706366ca2c594085c5067b14ad82dc66fd8916f0c49b5cc8c0ca26`; artifact zip sha256
`c23732d49865dcedffbcee6fc1e94df09aa4dacc0cd633b02e03f5d73ed7f1c2`; screenshot `test-failed-1.png` sha256
`58d8b93773485df011f9527b88382a0777e7d5b1cf273808e1c3f0055a0141bd`, not committed):

| t (trace ms) | step | page state (DOM snapshot rebuilt from the trace) |
|---|---|---|
| 31510–31542 | click "New resource" | Vault |
| 31543–31545 | `toHaveURL(/\/resources\/new$/)` passes | Vault (h1 "Vault", 3 table rows) |
| 31546–31551 | `getByRole('heading', { level: 1 })` visible ×2 | Vault — the h1 that matched is "Vault" |
| 31552.0–31553.3 | `fitViewportToContent` measures → **720** | before snapshot: Vault |
| 31559.9 / 31560.1 | `GET /api/v1/folders`, `GET /api/v1/tags` sent | — |
| 31560.8 | (after snapshot of the measure call) | h1 "New resource", form, "Loading folders…", "Loading tags…" |
| 31561.7 | `setViewportSize(1280×720)` | form loading |
| 31588 | axe injected | form loaded (tag list present), taller than 720 px |
| 31644–31708 | `axe.runPartial` | → 4 × `color-contrast` incomplete |

Files: `ci-52843149535-a1-call-log.txt` (Playwright call log), `ci-52843149535-a1-dom-states.txt` (h1 / form / rows /
loading hints per snapshot), `ci-52843149535-a1-network.txt` (API requests),
`ci-52843149535-viewport-heights.txt` (`/resources/new` viewport per engine/theme: **720** on the failed state, 978–1009
everywhere else, attempt 1 and attempt 2). Scripts: `trace-call-log.py`, `trace-dom-states.py` (rebuilds Playwright's
incremental DOM snapshots), `trace-network.py`, `report-viewport-heights.py`.

Why the old screen was still there: the router updates the URL synchronously and React commits the new screen later,
from a scheduler task (react-router v7 wraps navigations in `startTransition`). `ui.openShellRoute('/resources/new')`
waited for the URL and for *a* visible h1, which both hold before the commit. A loaded runner makes the gap long enough
for the measurement to fall in it.

### Deterministic reproduction

`qa-probe-t_e22bfa99.spec.ts` forces the CI order instead of waiting for a slow runner: it holds React's scheduler
tasks (`MessagePort.postMessage`) from just before the click and releases them on the harness's first
`setViewportSize` (right after the measurement), or after 1 s if the harness waits for the new screen first.

| run (local, web-chromium, 3 iterations × dark + light) | h1 when the helper returned | viewport | incomplete | result |
|---|---|---|---|---|
| `probe-master` — master `5b25edf` fixtures + harness | Vault (6/6) | 720 | `color-contrast` 6/6, the 4 CI targets | 2 failed |
| `probe-old-helper` — master helper + this harness | Vault (6/6) | 986 | 0 | 2 passed |
| `probe` — this branch | New resource (6/6) | 986 | 0 | 2 passed |

Transcripts: `local-probe-master.txt`, `local-probe-old-helper.txt`, `local-probe.txt`. The middle row shows the
harness layer alone recovers even when the caller's readiness check is wrong.

## AC 2 — stable, deterministic state before measuring

- `tests/e2e/web/support/fixtures.ts`: `SHELL_HEADINGS` maps each shell route to its h1; `openShellRoute` and
  `openFromNav` return only once that h1 is visible **and** is the page's only h1 (`expectShellScreen`).
- `tests/e2e/web/support/axe.ts`, `gradeRoute`:
  - `waitForSettledPage` before and after sizing the viewport: for 10 consecutive animation frames, no
    `aria-busy="true"`, no visible loading text ("Loading folders…", "Saving…", …), no running animation or transition
    (`document.getAnimations()`), and an identical signature (path, h1, content height, box of every element in
    `<main>`); throws with the last observation after 10 s;
  - the viewport is re-fitted (at most 3 rounds) until no scroll container clips content (`clippingContainers`; the
    document and 1 px `.visually-hidden` regions are not scroll containers that hide content);
  - soft assertions: no scroll container still clipping after the fit, and the screen (path, h1, `<main>` height)
    unchanged between before and after the axe scan — a future race fails with its cause named instead of a
    misleading "partially obscured".
- Unchanged: the rule set (default + `target-size`, every default rule must run), `violations == []`,
  `incomplete == []`, the ≥ 1 node vacuity guard, both deliberate mutations, `KNOWN_VIOLATIONS`.

## AC 3 — 20 consecutive runs, dark and light, Chromium; negative control red

| run | what | result |
|---|---|---|
| local `spec20` | the real tests `a11y-axe.spec.ts` "authenticated routes … (dark)" and "light theme …", `--repeat-each=20`, web-chromium | 40 passed; 40 `/resources/new` records (20 dark, 20 light), all `violations=0 incomplete=0`, `mutation[color-contrast]=color-contrast` 40/40; all 440 A11Y records of the run `incomplete=0 violations=0`, no mutation `NONE` |
| local `loop` | `qa-loop-t_e22bfa99.spec.ts`: Vault → New resource → `gradeRoute`, 20 × dark then 20 × light, web-chromium | 2 passed, 40 GREEN / 0 RED |
| CI [run 52850478005](https://github.com/zeldadil/password-manager/actions/runs/52850478005), draft PR #239 (DO NOT MERGE, closed after) | the same loop spec added to the suite, all three engines | `SUMMARY … red=0` on web-chromium, web-firefox, web-webkit × dark, light (120 iterations, all `incomplete=0`, both mutations fail); whole suite 180 passed, 3 skipped |
| local `nc-a` | negative control: `--foreground` of the real stylesheet pushed near the background (both themes) | 2 failed, 4/4 iterations RED (`axe violations on /resources/new …`, e.g. 1.41:1) |
| local `nc-b` | negative control: the harness's color-contrast mutation turned into a no-op | 2 failed, 4/4 iterations RED (`mutation "theme token --foreground set near the background" did not fail color-contrast`) |

Transcripts: `local-spec20.txt`, `local-loop.txt`, `ci-52850478005-e2e-qa-loop.txt` (the `QA-LOOP` lines and the
suite summary of the e2e job log; full log sha256 `66e0450d5d265dfb38ece8244cf7fc2163019f35bd3529c214534c16cb4f6ecf`),
`local-nc-a.txt`, `local-nc-b.txt`. Local runs: Node 22, Playwright 1.63.0, Chromium build 1243, ports 3390/3391/4390.

These runs were recorded on `3e8192b` (fix on master `5b25edf`). Master then moved to `66b4cf0` (`t_2a31a1f1` button
theme tokens, `t_be545e32`) and was merged into the branch with no conflict; on the merged head the loop was run again
(`local-merged-loop.txt`: 20 × dark, 20 × light, `red=0`) and the full `a11y-axe.spec.ts` once on web-chromium (4 passed,
27 A11Y records, all `violations=0 incomplete=0`). The PR's own CI run covers the three engines on the final head.

## Reproduce

```sh
pnpm install --frozen-lockfile
bash tests/evidence/t_e22bfa99/reproduce.sh probe-master   # red: the CI failure, forced
bash tests/evidence/t_e22bfa99/reproduce.sh probe          # green on this branch
bash tests/evidence/t_e22bfa99/reproduce.sh loop           # 20 x dark + 20 x light
bash tests/evidence/t_e22bfa99/reproduce.sh spec20         # the real spec tests x20
bash tests/evidence/t_e22bfa99/reproduce.sh nc-a           # must be red
bash tests/evidence/t_e22bfa99/reproduce.sh nc-b           # must be red
bash tests/evidence/t_e22bfa99/reproduce.sh trace <unzipped trace.zip dir>
```

The probe and loop specs live here, not in `tests/e2e/web/`, so the suite does not run them; `reproduce.sh` copies
them in for the run and removes them afterwards (and restores any file it mutated).
