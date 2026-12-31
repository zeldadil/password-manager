# t_6ef406f5 — theme.test.ts checked only the first hardcoded colour per file

## Defect

`apps/web/src/theme.test.ts` → "keeps every component and stylesheet free of hardcoded
colors" called `content.match(HARDCODED_COLOR)` with a regex that had no `g` flag, so only
the **first** colour literal of each file was examined. In
`apps/web/src/components/layout/layout.css` the first literal is an allowed shadow
(`rgba(0, 0, 0, 0.15)`, line 276), which hid the real violation on line 352:

```css
box-shadow: 0 0 0 2px rgba(/* accent */ var(--accent-rgb, 99, 102, 241), 0.25);
```

`--accent-rgb` is defined nowhere, so the hardcoded indigo fallback is what renders.

## Test change (this PR, qa)

- `HARDCODED_COLOR` now has the `g` flag; `hardcodedColors()` walks every match with
  `matchAll` and drops only exact `rgba(0, 0, 0, <alpha>)` shadow overlays (anchored at
  both ends).
- The file-scan test collects **all** violations as `file:line "value"` and asserts the
  list is empty, so one run reports every offender.
- New non-vacuity test: a synthetic stylesheet whose first colour is an allowed shadow must
  still report the three later violations, with their line numbers.

## Evidence (Node 22, vitest 3.2.7)

Transcripts produced by `bash tests/evidence/t_6ef406f5/reproduce.sh origin/master`:

| File | What it shows |
|---|---|
| `old-test-on-base-css.txt` | master's test on master's `layout.css`: `3 passed (3)` — the gap |
| `hardened-test-on-base-css.txt` | hardened test on master's `layout.css`: `1 failed`, names `components/layout/layout.css:352` |
| `hardened-test-on-worktree-css.txt` | hardened test on the branch's `layout.css` after the CSS fix (commit 36a3f74): `4 passed (4)` |

Host paths in the transcripts are replaced by `<repo>`.

## CSS fix

Owned by `frontend` (layout.css is frontend code; qa does not patch it), card `t_045af08a`, pushed
onto this same branch (commit 36a3f74) so the PR never turns `master` red:
`.folder-name-dialog__input:focus` now uses `box-shadow: 0 0 0 1px var(--accent)`; the input's
`border-color: var(--accent)` already gives the focus indicator.

All three transcripts were regenerated on the branch with `origin/master` (fd9ccb9) merged in.
