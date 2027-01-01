# t_21e1cd4b — delete a vault entry (detail window and edit form)

Architect decision on t_7b183d35: V1 needs a delete. The API already has
`DELETE /api/v1/resources/:id` (soft delete, Update or above, 403 / 404).

## Change

- `apps/web/src/api/resourceDelete.ts` (new) — `deleteResource` (the DELETE call),
  `describeDeleteError` (fixed texts: 403 "You do not have permission to delete “X”. Nothing was
  deleted.", 404 "“X” no longer exists. It may have been deleted elsewhere.", other 4xx "Could not
  delete “X”. Nothing was deleted. Try again.", no reply / 5xx / malformed reply "The deletion of
  “X” could not be confirmed. Check your connection and try again." — never the server message),
  `canDeleteResource` (see **Open point** below), and `forgetDeletedResource`: it removes the row
  from every cached `['resources', …]` list at once (vault, search, tag filter, Tags screen), marks
  the entry's own reads (`resource-metadata`, `resource-form`) stale **without** refetching them
  (no GET of a deleted id), then refetches the active lists so the rows and the count come from the
  server. No reload.
- `apps/web/src/components/DeleteResourceDialog.tsx` + `.css` (new) — the confirmation:
  `role="alertdialog"`, `aria-modal`, named "Delete “X”?", described by "The entry “X” and its
  password will be removed from your vault. You cannot undo this from the web app." Focus starts on
  **Cancel** (a stray Enter cancels); Tab / Shift+Tab stay inside; Escape cancels; focus goes back to
  the Delete button on cancel. While the DELETE runs both buttons are disabled, Escape is ignored
  and the focus stays in the dialog. A failure stays in the dialog (`role="alert"`), focus back on
  Delete for a retry. Keyboard events are stopped so the window behind does not react. The confirm
  button is `.btn--danger` (primitives, theme tokens `--danger`); no new colour.
- `apps/web/src/components/ResourceDetailModal.tsx` + `.css` — a **Delete** button
  (`.btn--danger`, `aria-haspopup="dialog"`) in a footer under a rule, shown once the entry has
  loaded. The confirmation opens as a sibling overlay; meanwhile the window is `inert` and hidden
  (`.resource-detail-overlay--behind`), its document Escape listener suspended. On success: the
  revealed password is dropped, "“X” was deleted." is queued, `onDeleted` (VaultPage) closes the
  window, then `forgetDeletedResource`. A DELETE that answers after the session ended (lock,
  sign-out, expiry → store generation bumped) announces nothing (SEC-001 D6).
- `apps/web/src/components/ResourceForm.tsx` + `.css` — edit mode only: **Delete** at the far end
  of the actions row (never on create, never before the entry loaded, disabled while saving). The
  confirmation names the **stored** name (not a rename still being typed). On success: announce,
  `navigate('/vault')`, `forgetDeletedResource`. On failure the form keeps every typed value.
- `apps/web/src/pages/VaultPage.tsx` + `.css` — a polite live region (`.vault-status`,
  `role="status"`, empty = 0 px, present before the text arrives so it is announced) shows "“X” was
  deleted."; after a delete from the window the focus goes to the page heading (the row that opened
  the window is gone).
- `apps/web/src/stores/resourceSaveStore.ts` — `announcement` / `announce` / `clearAnnouncement`,
  memory only, cleared by `reset()` (session end). The form has unmounted by the time /vault renders,
  hence the store.

## Open point (asked on the card, comment #1788)

CA1 says "visible only with Update or above". The API returns no effective level for the caller
(only `ownerId` and `permissionIds`), the web session does not know the user id, and V1 registers no
`/permissions` route, so no grant can exist: every entry a user can open is their own (Owner ≥
Update), and an entry without access is a 404 on GET (the window shows no Delete). The rule is
therefore one function, `canDeleteResource` = "the entry loaded", documented there; the server
stays the authority and its 403 is handled. If architect prefers a backend field
(`effectivePermission`) this is the only place to change.

## Tests

- Unit (Vitest, jsdom): `resourceDelete.test.ts` (13), `DeleteResourceDialog.test.tsx` (14, axe
  ×2), `ResourceDetailModal.delete.test.tsx` (13, axe), `ResourceForm.delete.test.tsx` (11, axe),
  `VaultPage.delete.test.tsx` (5: real route table and shell over a stateful stub — row gone, count,
  search, tag-filtered count, live region, heading focus, edit-form path, cancel = nothing),
  `resourceSaveStore.test.ts` (+2). Full `apps/web`: 77 files, 1104 tests green; `test:a11y` 82,
  `test:integration` 50; typecheck and lint (eslint + prettier) clean.
- Integration, real API (`tests/integration/web/vault-flows.integration.test.tsx`, flow 7): cancel
  (Escape) sends nothing; delete from the window with the tag filter on (`DELETE … 200` exactly,
  filtered count 2 → 1, server GET → 404, server list without it); search no longer finds it; delete
  from the edit form; no secret on the wire, nothing in Web Storage. Root lane
  `pnpm run test:integration:web`: 9 files, 45 tests green (flow 7 included).
- E2E (Playwright, `tests/e2e/web/resource-delete.spec.ts`, 3 tests): create through the form →
  Escape cancels (API still 200) → confirm → gone from the list, the count and the search,
  announced, heading focused, exactly one DELETE, API 404; edit form Cancel (nothing deleted) then
  confirm; an entry deleted by another client → the 404 shows in the confirmation, Cancel → the
  window still shows the revealed password. Green on **web-chromium and web-firefox** locally;
  WebKit cannot launch on this host (missing system libraries) — CI covers it.
- axe in the browser (`a11y-axe.spec.ts`): new states "delete confirmation" (dark and light) and
  "after a delete, status shown" (dark): 0 violations, 0 incomplete, on Chromium and Firefox. Whole
  web-chromium suite (visual excluded): 58/58.
- Visual (`visual.spec.ts`): new screen `modal-resource-delete`. Baselines rendered by the CI
  *Visual baselines* workflow, run **53190684727** on commit 1dcfa60, artifact copied as is:
  3 NEW (`modal-resource-delete-*`), 6 CHANGED (`modal-resource-detail-*`: the Delete footer;
  `form-resource-edit-*`: the Delete button), the other 42 byte-identical. Each of the 9 reviewed by
  eye (Chromium, Firefox, WebKit): no overflow, wrap OK.

  | PNG | sha256 |
  |---|---|
  | modal-resource-delete-web-chromium-linux.png | ce9a7393aaf7010c4b7740c975945094fb69d1cf04cc8d1cbab4036152def344 |
  | modal-resource-delete-web-firefox-linux.png | fab20a9c51e7b2a661db035043f5d8f867967f111ad4fe8e5e8497264bfb17b8 |
  | modal-resource-delete-web-webkit-linux.png | 5ee3f14985e2d8956fc7a72032619d5971bb948d6b201368bf37517cb69a4f06 |
  | form-resource-edit-web-chromium-linux.png | bc9607240d7e23dc6b62fa41f068eccd0bb69a4291d0f4488c9b11ef868d88ab |
  | form-resource-edit-web-firefox-linux.png | 661ea29f39fbde9ee7ae722b4cb5f23a4cf0acce3ae1c5547f24f3e2e8725008 |
  | form-resource-edit-web-webkit-linux.png | fa2797584bb2566854ed5108b3164e2b7686c2249c831228f73879bd38184967 |
  | modal-resource-detail-web-chromium-linux.png | 419e66a1dab4d60e0b0d4df91e95355d8dbc360b034ad1e1391354f31e4cba51 |
  | modal-resource-detail-web-firefox-linux.png | 3349f452dedb41cd6cd7e44044b31ceed52847d4c9c99ac4e75b3aab1cd3136d |
  | modal-resource-detail-web-webkit-linux.png | 87dd1cc936d2f4ecf85dcdf3f4f90da843f2cb5ec408402420575cc2df3f3e9c |

## Mutation probe

`node tests/evidence/t_21e1cd4b/mutate.cjs` — 34 mutants over the 6 changed source files, each run
against the 6 test files above; **34/34 KILLED**, full output in `mutation-results.txt`. M1 (the
window's Escape listener kept active under the confirmation) first survived: the dialog's
`stopPropagation` already hides Escape from it. A test now sends Escape with the focus on the body
(not from the dialog) and M1 is killed.

## Design note: one dialog on screen

The first version drew the confirmation over the visible detail window. axe (browser) then
reported `color-contrast` **incomplete** ("elmPartiallyObscuring") for the confirmation's title and
text: axe requires every text rect of a node to have the same element stack, and the text runs lay
over different parts of the window. The window is now hidden (and inert) while the confirmation is
open and comes back on Cancel: 0 incomplete.

## Known, not from this change

`pnpm run scan:test-data` (not a CI lane): master 21 findings; this branch 22. The extra one is
binary noise in the new PNG `modal-resource-delete-web-webkit-linux.png` ("Cm.Cn", line 8), the
same false positive the existing `modal-resource-detail-web-webkit-linux.png` already carries. The
changed source and test files scan clean (11 files, 0 findings).
