# FE-003k (t_8f8fb1fb) — vault UI integration tests: evidence

Acceptance criterion: *Full CRUD flows, folder drag-drop, tag assign, search, generator → create covered.*

**Change: tests only.** One new spec, `tests/integration/web/vault-flows.integration.test.tsx`, plus this folder. No
production file, no `package.json` and no lockfile changed. The spec runs in the root web integration lane
(`pnpm run test:integration:web`, CI job `integration`): that lane goes from 38 to 44 tests.

## What the spec runs against

- The real Fastify API (`createServer`) on a real SQLite file, migrations applied.
- The real web app (`buildRoutes()`: guards, `ConnectedAppShell` with the sidebar, every page) in jsdom.
- The real pm-v1 sign-in (Argon2id via argon2-browser WASM, HKDF, vault-key unwrap) and the real ADR-010 secret
  encryption. `global.fetch` is routed to `server.inject()` and each request is recorded.
- Each flow signs in as its own account, so no flow depends on another flow's data or on the run order.
- A second client of the same account (its own pm-v1 unlock: its own token and its own copy of the vault key) seeds
  data before the app renders, makes the "elsewhere" changes, and reads the server state back. So every secret the
  app stores is checked to decrypt with the account's vault key, not only with the app's in-memory key.

Each flow is checked on three levels: what the user sees, what went over the wire (method, URL, body, status), and
what the server stored.

## Flows

| # | Flow | Covered |
|---|---|---|
| 1 | Resource CRUD | Create in the form (the POST is 201 and carries the client id). Read: the list row shows username and URI, never the secret; the detail modal's Reveal shows the decrypted password, which is dropped on close. Update: rename + new password in the edit form → one `PATCH` 200; the stored secret decrypts to the new password. Delete: see "Known gap" below. |
| 2 | Folder CRUD on `/folders` | Create a root folder, then a nested one (the server stores `parentId`); rename; delete after the confirm. The server moves the subfolder to the root. The sidebar tree follows each write. Exact write trace: `POST 201, POST 201, PATCH 200, DELETE 200`. |
| 3 | Folder drag-drop in the sidebar tree | Drop on a folder → `PATCH {parentId: <target>}` 200, and the tree re-nests it. A drop into its own subfolder (a cycle) sends nothing. A drop on the tree background → `PATCH {parentId: null}`. The resource inside the moved folder keeps its `folderId`, and the vault still names its folder. |
| 4 | Tag assign on `/tags` | Create 2 tags in the form. Assign both by name (`Work, finance`, case-insensitive) → one `PATCH {tagIds: [work, finance]}`. Remove one → `PATCH {tagIds: [work]}`. The sidebar tag filters the vault (`filter[tag]` sent, only the tagged resource listed, button `aria-pressed`). Clear the filter. Delete the tag → `DELETE` 200; the server strips it from the resource and the sidebar drops it. |
| 5 | Search | Typing `DEVOPS` sends fewer requests than keystrokes (debounce), and the last one carries the full term. Matches come from name, username and URI, case-insensitive (3 of 4 rows). A no-match message. Clear restores the 4 rows. Search AND tag filter: both `filter[search]` and `filter[tag]` in one request, 1 row. |
| 6 | Generator → create | Passphrase, 5 words, `.` separator → "Fill form" → create → the stored ciphertext decrypts to that passphrase. Password, 40 characters, no symbols → same check. The generator in the edit form replaces the password (`PATCH` 200; decrypts to the new value). |

Flows 1 and 6 also check that no typed or generated password appears in any request URL or body, and that
`localStorage` and `sessionStorage` stay empty. The URL/body check (`expectWireFreeOf`) reads `allWire`, the whole
test's traffic (sign-in, create POSTs, edit PATCHes), which only `beforeEach` resets. The per-step `wire` list that
the flows reset with `wire = []` is used only for step-level assertions. (Fix for qa's B1 on PR #273: the check used
to read `wire` and so saw only the last PATCH, never the create POSTs.)

## Known gap: no "delete resource" action in the web UI

The API has `DELETE /api/v1/resources/:id` (BE-003b), but `apps/web` has no UI that calls it, and the FE-003 backlog
(FE-003a…i) never specified one. So flow 1 makes the delete through the second client and pins how the UI reacts: the
row goes away on Refresh, and `/resources/:id` shows "Resource not found.". The product decision (does V1 need a UI
delete?) is raised on card `t_7b183d35` (architect). No production code was added for it.

## Proof that the tests fail when the code breaks: 19/19 mutants killed

`mutate.cjs` (run: `node tests/evidence/t_8f8fb1fb/mutate.cjs <repo root>`) applies each mutant to one production
file, runs only the flow that should catch it (`-t`), and restores the file in `finally` (`git status` was clean after
the run). Full output: `mutation-results.txt`. Each line shows the assertion that failed.

| Flow | Mutants (all KILLED) |
|---|---|
| 1 CRUD | C1 create drops the username · C2 Reveal shows nothing · C3 Refresh does not re-read · C4 a deleted resource is not reported as not found · Q3 the create POST body carries the plaintext password (`hint: password`, qa's mutant; fails with "POST /api/v1/resources leaks a password") |
| 2 Folders | F1 the chosen parent is ignored · F2 writes do not re-read the folder list |
| 3 Drag-drop | D1 a drop on a folder moves to the root · D2 no cycle guard · D3 a drop on the tree background does nothing |
| 4 Tags | T1 assign by name is case-sensitive · T2 remove keeps the wrong tag · T3 the tag filter is not sent |
| 5 Search | S1 the search term is not sent · S2 no debounce (`SEARCH_DEBOUNCE_MS = 0` → 6 requests for 6 keystrokes) · S3 search not ANDed with the tag filter |
| 6 Generator | G1 "Fill form" does not fill the password · G2 the separator is ignored · G3 the length is ignored |

## Stability

- `loop-idle-10x.txt`: the spec 10 times in a row on an idle host: 0 failures, about 24 s per run, 0 act() warnings.
- `loop-load-10x-4hogs.txt`: 10 times under 4 busy loops on 4 CPUs: 0 failures, about 34 s per run, 0 act() warnings.
  Produced by `loop.sh <repo> <runs> <hogs>`.
- No timeout was raised. The spec uses the same `asyncUtilTimeout: 30 s` and 120 s per-test budget as
  `resource-form.integration.test.tsx`, because each sign-in runs a real Argon2id derivation.

## Lanes run locally (Node 22.23.4)

- Root `pnpm run test:integration:web`: 9 files, 44/44 pass (master: 8 files, 38).
- `apps/web`: `pnpm typecheck` exit 0; `pnpm lint` 0 errors (3 warnings, all in files this change does not touch);
  `pnpm test:integration` 50/50.
- Type check of the new spec with a throwaway tsconfig (`tests/integration/web` is in no project tsconfig): 0 errors
  in the spec.
- `scan:test-data`: 19 findings on master and 19 on the branch, none in the new files. (A first draft used
  `searches.at(-1)`, which the scanner reads as the `.at` TLD; it now uses an index.)
- Not run locally: the `apps/web` unit and a11y lanes (no `apps/web` file changed) and Playwright (no UI change). CI
  runs all of them.
