# FE-003l (t_a79d6edc) — a11y tests: evidence

Branch `feature/t_a79d6edc-a11y-tests`. Everything below was run on this host
on 2026-12-31 against this branch; nothing is copied from CI.

## What the card asked, and where it is tested

| Acceptance criterion | Spec | How |
|---|---|---|
| Keyboard navigation across the entire vault | `apps/web/src/a11y/keyboard.a11y.test.tsx` | Real Tab / Shift+Tab sweep of **every** screen of the route table (8 shell routes, derived from `buildRoutes()` + 3 pre-auth) on a populated vault: every tab stop reached once, in DOM order, no positive tabindex, skip link first, every stop named, Shift+Tab walks back, one tab stop per tree. Keyboard-only journey: search, row → detail modal (Enter and Space), reveal/hide, open a resource, tag filter on/off, every primary-nav entry (focus lands on `<main>`). WAI-ARIA tree pattern on the sidebar folders. |
| Modal focus trap | same file, `modal focus trap` | Resource detail, Rename folder, Create subfolder: focus moves in on open, two full Tab and Shift+Tab cycles never leave the dialog and visit every control, Escape / Cancel close it, focus returns to the opener. Folder actions menu: real DOM focus follows arrows / Home / End; Escape and Tab return focus to the folder. |
| Screen-reader labels | `apps/web/src/a11y/labels.a11y.test.tsx` | axe-core (jsdom-evaluable rules) on all 8 shell screens **with data** and on 5 interactive states (modal masked + revealed, tag filter, tree expanded + actions menu, rename dialog), `violations == []` **and** `incomplete == []`, naming rules required in `passes`. Plus contracts axe has no rule for: distinct per-row control names, tree name/level/expanded, tag `aria-pressed`, masked password announced as hidden and the revealed secret outside any live region, copy notice as a status message, theme toggle name vs state, distinct landmark names. |
| Colour contrast | `apps/web/src/a11y/contrast.a11y.test.ts` | Every colour pairing the stylesheets declare, resolved to hex per theme (dark + light): text ≥ 4.5:1 (own background, else both page surfaces), focus outlines / focus borders ≥ 3:1, no `outline: none` without a `:focus` replacement — covering hover / focus / pressed states a rendered scan never shows. Rendered contrast in 3 engines stays with `tests/e2e/web/a11y-axe.spec.ts` (QA-002d). |

Shared test helpers: `apps/web/src/a11y/fakeVault.ts` (real route table, session
with a real non-extractable vault key, populated fetch stub that records every
request it could not serve — each spec asserts that list is empty) and
`apps/web/src/a11y/focus.ts` (tabbable set incl. radio-group stops, accessible
name via `dom-accessibility-api`).

## Defects the new specs found (all fixed on this branch)

1. **Sidebar folder tree not keyboard-operable at all** — treeitems were not
   focusable, so rename / delete / create-subfolder from the sidebar were
   mouse-only; the context menu documented Shift+F10 but nothing implemented it.
   Now: roving tabindex, Up/Down/Home/End/Left/Right, Shift+F10 and the
   ContextMenu key; focus returns to the folder; menu and dialogs rendered
   outside `role="tree"` (a tree may only own treeitems/groups).
2. **Folder name dialog** (`aria-modal="true"`) had no focus trap and did not
   restore focus.
3. **Folder actions menu**: arrow keys moved a CSS class, not DOM focus (screen
   readers announced nothing); `aria-selected` is not allowed on `menuitem`;
   Tab left the menu open.
4. **RouteFocusManager**: returning to the *first* screen of the session
   (e.g. /vault → /folders → /vault) never moved focus to `<main>`.
5. **Theme toggle** had `aria-pressed` while its name changes with the state
   ("Switch to light mode, pressed").
6. ResourceForm tag checkboxes: explicit `for`/`id` added — jsdom matches
   `label[for="null"]` against labels without `for`, so axe reported every tag
   label as a second label of every checkbox (`form-field-multiple-labels`
   incomplete). Browser behaviour unchanged.
7. Dead `.folder-tree__rename-*` CSS (inline rename was replaced by the dialog)
   removed — it removed the outline with no replacement.

## Found, not fixed here (follow-up cards, children of t_a79d6edc)

- `t_9da0d24f` (architect, decision) — WCAG 1.4.11: `--border` on the page
  surfaces is 1.36–1.55:1, and it is the only boundary of text inputs.
  Palette tokens map to the Hermes desktop theme → design decision.
- `t_60cc8404` (architect, decision) — re-parenting a folder is drag-and-drop
  only (WCAG 2.1.1 / 2.5.7); "Move…" moves to the root without asking.
- `t_6ef406f5` (qa) — `theme.test.ts` checks only the first hardcoded colour
  per file; a hardcoded `rgb` fallback in `layout.css` slips through.

## Lane results (this branch, this host)

| Lane | Command | Result |
|---|---|---|
| typecheck | `cd apps/web && pnpm typecheck` | exit 0 |
| lint | `cd apps/web && pnpm lint` | exit 0 — 0 errors, 3 warnings (all pre-existing: SessionProvider ×2, VaultPage ×1) |
| unit (incl. the a11y specs) | `cd apps/web && pnpm test` | 66 files, 932 tests passed (re-run after the one contract fix below) |
| a11y | `cd apps/web && pnpm test:a11y` | 4 files, 75 tests passed |
| integration | `cd apps/web && pnpm test:integration` | 3 files, 46 passed |
| root web integration | `pnpm run test:integration:web` | 7 files, 35 passed |
| e2e (Chromium) | `E2E_API_PORT=3376 E2E_CLOCK_PORT=3377 E2E_WEB_PORT=4376 npx playwright test --project=web-chromium` | 50 passed (incl. visual baselines, browser axe, folders) |
| synthetic data | `node scripts/qa/scan-test-data.mjs` | 18 findings — identical count to `origin/master` (pre-existing); none in files of this branch |
| docs policy hygiene | `node scripts/qa/validate-docs.mjs --checks=policy-hygiene --all-md --include-evidence` | PASS (226 ok) |

Firefox / WebKit e2e were not run on this host (WebKit cannot launch here:
missing system libraries); CI runs the three engines.

The first full `pnpm test` run had 1 failure — `buttonStyles.contract.test.ts`
reads a `<button>` opening tag up to its first `>`, and the new `ref={(el) => …}`
callback sat before `className`. Fixed by moving `ref` last (comment in
`FolderContextMenu.tsx`); the re-run of that contract + the layout and a11y
suites passed (17 files, 261 tests), and the mutation control run below re-ran
the whole a11y lane green.

## Mutation check — the new checks can fail

`node tests/evidence/t_a79d6edc/mutation-check.mjs` (from the repo root) plants
16 defects one at a time, runs the spec meant to catch each, restores the file
in `finally`, and verifies `git status apps/web/src` is clean afterwards.
Output: [`mutations.txt`](./mutations.txt) — control green, **16/16 caught**.
