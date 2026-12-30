# Evidence — t_af3091c3: vault list Folder and Tags columns always empty

Branch `frontend/t_af3091c3-folder-tag-names`, based on `origin/master` af4e63c.

## Defect

`VaultPage` typed each row as `{ folderName, tags: string[] }` and rendered those fields.
`GET /api/v1/resources` (ADR-004 Resource, `toDTO` in `apps/services/api/src/routes/resources.ts`)
returns `folderId` and `tagIds` only. In a real session the Folder and Tags cells were always "—".
The unit tests passed because their mocks carried `folderName`/`tags`.

## Fix (client-side, no API or ADR-004 change)

- `ResourceRow` now matches the API: `folderId`, `tagIds`. No `folderName`/`tags`.
- `VaultPage` resolves the ids with two lookups, `GET /folders` and `GET /tags`. They read every
  page through `listAll` (`per_page=100`, the API cap), use the query keys `['vault-lookup', path]`
  and `staleTime: 0`, so a folder or tag renamed on its own screen shows its new name on the next
  visit to /vault.
- A lookup runs only when some row needs it: no folder on any row means no `GET /folders`, and
  no tag means no `GET /tags`.
- The names are resolved **after** the FE-003i optimistic overlay is applied, so a pending edit
  that moves a resource or changes its tags shows the new folder and tag names right away. Before,
  the overlay set `folderId`/`tagIds` but the cells read `folderName`/`tags`.
- Tags are listed in the resource's own `tagIds` order.
- An id with no name never shows "—", because "—" means "none":
  - while the lookup is in flight, the cell shows "Loading…" (one per Tags cell);
  - if the lookup fails, or the id is not in the list, the cell shows "Unknown folder" / "Unknown tag".
  Both are muted and italic (`.vault-unresolved-cell`, `.vault-tag--unresolved`). The list itself stays usable.
- E2E: removed the two `test.fail()` annotations (folders.spec.ts and tags.spec.ts, "the vault list
  shows …") and their two rows in `tests/e2e/web/README.md` › Known defects.

Security: folder and tag names are non-secret metadata (AR-2). The lookups use the same session
request path as the resource list, keep everything in the in-memory React Query cache, and add no
storage or logging. Fixtures are synthetic.

## Tests

`apps/web/src/pages/VaultPage.test.tsx`:

- Existing mocks moved to the real API shape (`folderId`, `tagIds`). "renders a row per resource"
  now goes through a URL-routed fetch stub with `/folders` and `/tags` answers.
- New block "Folder and Tags columns resolve ids to names (t_af3091c3)", 6 tests: names shown, and
  tag order kept; no lookup request when no row needs one; second page of folders/tags read;
  "Loading…" while in flight; "Unknown …" on lookup failure, with the list still usable; pending
  optimistic edit shows the new folder and tag names.
- RED first: on the unfixed `VaultPage.tsx` these 6 tests failed (5 new tests and the rewritten
  "row per resource"). "No lookup request" passes on both versions because the old code made no
  lookups at all; mutant M1 below covers it.

`apps/web/src/pages/TagsPage.test.tsx`: `renderWithResources` answers by URL instead of call order.
/vault now reads `GET /tags` before /tags reads it, so an ordered stub fed the tag list to the wrong
call.

## Runs (local, 2026-12-30, Node 22, pnpm 9.12.0)

| Command | Result |
|---|---|
| `cd apps/web && npx vitest run` | 53 files / 720 tests passed (6 of them new, in `VaultPage.test.tsx`) |
| `pnpm typecheck` (root) | exit 0 |
| `pnpm lint` (root) | 0 errors; apps/web 6 warnings (the same 6 already on master) |
| `cd apps/web && pnpm test:a11y` | 24/24 passed |
| `pnpm test:integration:web` | 7 files / 35 tests passed |
| `npx --yes markdownlint-cli2@0.14.0` | no findings in tracked files (local only: the git-ignored `test-results/` Playwright artifacts) |
| `pnpm exec playwright test --project=web-chromium tests/e2e/web/folders.spec.ts tests/e2e/web/tags.spec.ts` | 5 passed, 1 skipped (tag filter `fixme`). "the vault list shows the folder …" and "… the tags …" pass with no `test.fail()`. "Tags screen … right after it is assigned" is still the expected-fail of t_f14e9e6c |
| Same two specs, `-g "the vault list shows"`, with master's `VaultPage.tsx` restored (negative control) | 2 failed: Folder `Expected "e2e-folder-…" Received "—"`; Tags `Expected substring "e2e-tag-…" Received "—"` |
| `pnpm exec playwright test --project=web-chromium` (whole web suite) | 12 passed, 1 skipped; the only ✘ are the 2 remaining expected-fail tests (t_e74cfcda, t_f14e9e6c) |

## Mutation probes (`VaultPage.tsx`, each run against `VaultPage.test.tsx`)

| Mutant | Result |
|---|---|
| M1 lookups always fetched (no "needed" gate) | KILLED (5 tests) |
| M2 pending lookup shown as "Unknown" | KILLED (1) |
| M3 one page instead of `listAll` | KILLED (1) |
| M4 tags sorted instead of the resource's order | KILLED (1) |
| M5 lookups ignore the optimistic overlay | KILLED (1) |
| M6 unresolved folder shown as "—" | KILLED (2) |
