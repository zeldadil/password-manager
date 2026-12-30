# Evidence — FE-003i (t_c7258993): client-side decryption + optimistic updates

Branch `frontend/t_c7258993-optimistic-updates`. Round 1 (dab9b9f) was based on `origin/master` a1758b3 (FE-003e squash). Round 2 (rework after QA verdict 1418) is rebased onto `origin/master` 989fa06.

## Acceptance criteria → where they are covered

| AC | Implementation | Tests |
|---|---|---|
| 1. Secret decrypted in memory using the vault key from unlock, never persisted to localStorage/IndexedDB | Already delivered by FE-003d (#195, 415bf2a): `ResourceDetailModal` reveals with `decryptResourceSecret` under the session `vaultKey`, plaintext in component state only. Not re-implemented here (architect note on the card, 2026-12-30). The new edit flow keeps the same rule: a new password is encrypted on the form (`prepareResourceUpdate`), and the background PATCH carries ciphertext only. | `ResourceDetailModal.test.tsx` › "never opens IndexedDB while revealing and copying (FE-003i)" (new); existing "writes nothing to localStorage or sessionStorage". `VaultPage.optimistic.test.tsx` › "a password change is encrypted on the form; the plaintext reaches no storage, cache or overlay" (IndexedDB spy, Web Storage, query cache, overlay store, DOM). |
| 2. Optimistic updates for UI responsiveness, rollback on API error | `stores/resourceSaveStore.ts` (in-memory overlay + notices, allow-listed metadata only), `api/optimisticEdit.ts` (apply → PATCH → confirm or roll back), `ResourceForm` edit path (prepare on the form, then optimistic + back to /vault), `VaultPage` and `ResourceDetailModal` render the overlay, `SaveNotices` shows rollback alerts, `SessionProvider.clear()` resets it all. | `resourceSaveStore.test.ts` (14), `optimisticEdit.test.ts` (21), `VaultPage.optimistic.test.tsx` (15), `resources.test.ts` (+2), full-stack `tests/integration/web/resource-form.integration.test.tsx` (+2, real Fastify + SQLite). |

## Design decisions (also on the card, comment #1404)

- **Edit is optimistic, create stays pessimistic.** Create's idempotent retry (FE-003e: same id after an unconfirmed save, 409 `/id` check, re-encrypt under a new id) needs the form and the typed password. Making it optimistic would keep the plaintext alive after the form is gone.
- Everything that needs the plaintext runs **on the form** first: GET of the stored secret, decrypt, re-encrypt. Only then does the vault show the new metadata, and the form goes back to /vault. Errors found at that stage (decrypt or encrypt failure, failed GET) still show on the form.
- **Overlay, not cache surgery.** The React Query cache stays the server's truth. The optimistic values are an in-memory overlay that `VaultPage` and the detail window apply when they render. A refetch that lands before the PATCH (refresh, refetch on mount) cannot wipe them, and a rollback only removes the overlay entry. A token per edit means a failed older edit never undoes a newer one. On success, the overlay is dropped only after the refetch, so the old values never flash back.
- **Rollback notice** (`role=alert` on /vault): fixed text plus the resource name, an "Edit again" link (none on 404), and Dismiss. A server message is never echoed. If no reply, a malformed reply or a 5xx comes back, the notice does not say "not saved": it says the vault now shows what the server has. After a 401 (refresh refused, so the session has ended), there is no notice, because it would leak into the next session.
- **An edit belongs to the session that started it** (round 2, QA verdict 1418 + architect 2026-12-30 12:17). `reset()` (called by `SessionProvider.clear()` on lock, sign-out and expiry) bumps a store `generation`. `startOptimisticEdit` captures it at the start; a PATCH answer (any status, network error, or success) that arrives after the generation changed is ignored: no rollback, no notice, no refetch (outcome `discarded`). Before, only a 401 was guarded, so a 403/500/network failure landing after Lock vault left a notice naming the resource for the next session.
- **A failed edit drops only its own fields** (round 2, QA non-blocking finding). The overlay keeps each in-flight edit separately (`edits`, oldest first) and shows them merged. `settle()` removes that edit only, so an older edit that fails while a newer one is pending no longer leaves its rejected value on screen next to "Nothing was saved".

## Round 2 runs (rebased on origin/master 989fa06, local, 2026-12-30)

| Command | Result |
|---|---|
| `cd apps/web && pnpm test` | 53 files / 714 tests passed (round 1: 697; +17) |
| `cd apps/web && pnpm typecheck` | exit 0 |
| `cd apps/web && pnpm lint` | 0 errors, 6 warnings (same pre-existing 6) |
| `cd apps/web && pnpm test:a11y` | 24/24 passed |
| `pnpm test:integration:web` (root) | 7 files / 35 tests passed |
| `gitleaks protect --staged` | no leaks found |
| QA attachment 369 appended verbatim to a temporary copy of `VaultPage.optimistic.test.tsx` (copy deleted afterwards) | 4/4 passed. After lock: `notices=0 []` for 403, 500 and network (were `notices=1` on dab9b9f). Overlap probe: after A failed, `overlay={"description":"desc-B"}` (was `{"name":"Renamed-A","description":"desc-B"}`); after B saved, `overlay=null` |

New tests: page › "optimistic edit — a failure that lands after the session ended" (lock and sign-out × 403 / 500 / network, adapted from qa attachment 369, also asserting no overlay and no refetch); runner › "the session ended before the answer" (403, 500, network, unexpected throw, success; an edit of the next session is untouched) and "an older edit that fails while a newer one is pending drops only its own fields"; store › per-edit settle (3) and generation bump (1).

## Round 1 runs (dab9b9f, local, 2026-12-30)

| Command | Result |
|---|---|
| `cd apps/web && pnpm test` (baseline on a1758b3, before any change) | 50 files / 661 tests passed |
| `cd apps/web && pnpm test` (branch) | 53 files / 697 tests passed |
| `cd apps/web && pnpm typecheck` | exit 0 |
| `cd apps/web && pnpm lint` | exit 0: 0 errors, 6 warnings, all pre-existing (SessionProvider ×2, FolderContextMenu ×2, TagsPage, VaultPage `vaultColumns` export); Prettier clean |
| `pnpm test:integration:web` (root) | 7 files / 35 tests passed (was 33; +2 FE-003i full-stack) |
| `node scripts/qa/scan-test-data.mjs` | FAIL, 14 findings, all in pre-existing files (`apps/services/api/tests/*`, `PasswordGeneratorPanel.test.tsx`), the known false positives listed in CLAUDE.md pitfall 7; none in a file this branch adds or changes |

## Negative controls (mutation probes)

`tests/evidence/t_c7258993/mutate.mjs` rewrites one source file per probe, runs the listed specs, then restores the file. Full output: `mutation-run.txt` (round 2 run, on the rebased tree; M1, M5, M6 and M7 were re-targeted to the new code). All 11 mutants are killed:

| Probe | Killed by |
|---|---|
| M1 no rollback on API error | 11 tests (runner + page 403 / no-reply) |
| M2 vault list ignores the overlay | 14 page tests |
| M3 form waits for the PATCH (not optimistic) | 14 page tests |
| M4 `SessionProvider.clear()` keeps overlay/notices | page › "locking the vault drops the pending overlay and the notices" + the 6 after-session-end page tests |
| M5 store keeps the raw patch (no allow-list) | store › "begin() stores a sanitized patch only" |
| M6 settle ignores the edit token (drops every in-flight edit) | 6 store + runner "newer/older edit" tests |
| M7 overlay dropped before the refetch | runner › "keeps the overlay until the refetch is done" |
| M8 notice left after a 401 | runner › "a 401 after a refused refresh … leaves no notice" |
| **M9 negative control: no session-generation guard** (`stillValid` always true) | 12 tests: the 6 runner "session ended" tests and the 6 page lock/sign-out × 403/500/network tests |
| M10 `reset()` does not bump the generation | the same 12 + store › "reset() bumps the session generation" |
| M11 pre-fix settle (a failed older edit keeps its fields) | runner › "an older edit that fails … drops only its own fields", store › "settle() drops only that edit's own fields …" |

The tree was checked after the run: the mutated lines are back to their original text (`grep -cF` = 1 for each), and the full suite was re-run green (714/714).

AR-4: synthetic data only (example.test hosts, short generated literals).
