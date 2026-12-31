# FE-003j — Unit tests (t_70373f4b): evidence

Acceptance criterion: _list filtering, form validation, generator entropy, decryption logic,
optimistic-update rollback covered_.

All five areas already had unit tests from FE-003c…FE-003i. This card ran a coverage
audit over the modules behind those areas (temporary `@vitest/coverage-v8@3.2.7`, **not committed**:
`package.json` and `pnpm-lock.yaml` were restored before the commit), listed the uncovered
statements/branches, and added tests for the real gaps only. Tests only: no production file changed.

Every new test was then checked against a mutant of the code it pins (mutation-based RED):
**28 / 28 mutants killed** (`mutation-results.txt`, script `mutate.cjs`, run against this tree
with `node mutate.cjs <repo>/apps/web`; it restores each file after its run).

## What was added, per area

| Area                | File                                      | New tests | Gap closed (mutants)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------- | ----------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| List filtering      | `pages/VaultPage.test.tsx`                | 3         | whitespace-only search sends no filter (F3); term trimmed and query characters `& = #` encoded into ONE `filter[search]` (F2, F4); a row with `tagIds: null` shows no tags and needs no `/tags` lookup (F5)                                                                                                                                                                                                                             |
| List filtering      | `pages/VaultPage.tagFilter.test.tsx`      | 2         | `resourceListPath` encodes `& [ ] = # + %` so a term can neither add nor override `filter[tag]` (F1); `?tag=` with spaces / trailing slash ignored (F6)                                                                                                                                                                                                                                                                                 |
| List filtering      | `pages/TagsPage.test.tsx`                 | 1         | assign-by-name resolves case-insensitively across commas/spaces, skipping unknown names (F7)                                                                                                                                                                                                                                                                                                                                            |
| Form validation     | `components/ResourceForm.test.tsx`        | 1         | the name error stays while only spaces are typed and clears on the first real character (V1, V2)                                                                                                                                                                                                                                                                                                                                        |
| Form validation     | `pages/FoldersPage.test.tsx`              | 3         | rename: unchanged name (even padded) sends nothing (V3); padded name sent trimmed (V4); a refused rename keeps the editor, the reason and the typed name (V5)                                                                                                                                                                                                                                                                           |
| Form validation     | `pages/TagsPage.test.tsx`                 | 2         | assign input with only unknown names, or only separators, sends no PATCH (V6)                                                                                                                                                                                                                                                                                                                                                           |
| Generator entropy   | `generator/generator.test.ts`             | 9         | full alphabet = 94 chars / 32 symbols (G5); a class listed twice or reordered adds no entropy (G1); +log2(alphabet) per character over 8..128; 0 just outside bounds / non-integer; passphrase figure ignores separator and password-only options (G3); **measured Shannon entropy of real output = log2(alphabet)** for digits, symbols, all sets (G2: a generator that drops one symbol fails); label boundaries 74.999 / 99.999 (G4) |
| Decryption logic    | `api/resources.test.ts`                   | 7         | password change without a vault key fails before any request (D1); metadata-only edit needs no key; opens and re-seals under the **requested id, not the id in the GET reply** (AAD; D2, D3); secret under another vault key and malformed blobs (truncated IV, empty tag, non-base64) → generic `decryption failed`                                                                                                                    |
| Decryption logic    | `components/ResourceDetailModal.test.tsx` | 7         | Reveal decrypts with the id the modal was opened for, not the reply's id (D4); a reply naming the other resource cannot open its secret here; another vault key / malformed blobs → the one generic message, no detail (D6); a successful retry clears the error (D5)                                                                                                                                                                   |
| Optimistic rollback | `api/optimisticEdit.test.ts`              | 4         | a session that ends during the post-save refetch → `discarded`, the next session's edit untouched (O1); a rejected refetch after a rejected PATCH still rolls back, keeps the notice, resolves `failed` (O2); after a saved PATCH resolves `saved` (O3); after rollback `overlayRow` shows the server row again (O4)                                                                                                                    |

Total: **39 new tests** (web unit suite 841 → 880). Real WebCrypto (AES-256-GCM, shipped
`encryptResourceSecret`/`decryptResourceSecret`) everywhere crypto is involved; synthetic data
only (`example.test`, short generated literals).

Equivalent mutant, not counted: removing `if (!raw) return` in `TagsPage.handleResourceTagAssign`
cannot be observed — blank input yields no names, and the `ids.length === 0` guard returns anyway.

## Coverage (all web tests, target modules)

`coverage-before.txt` (master `bdb4ee2`) → `coverage-after.txt` (this branch). Notable:
`optimisticEdit.ts` 98.4 % → 100 % stmts / 94.3 → 100 % branches; `VaultPage.tsx` branches
98.2 → 100 %; `useTags.ts` 100 %; `FoldersPage.tsx` 95.9 → 97.9 % stmts. `generator.ts` and
`resourceSaveStore.ts` were already 100 %. The two file lists differ: the after-run adds
`hooks/useTags.ts` and leaves out modules this card did not touch.

Uncovered lines left on purpose (unreachable or not in the five areas): `ResourceDetailModal`
L198/L234 non-`SecretError` branch (`decryptNow` only throws `SecretError`); `resources.ts` L252
(end of an infinite `for`); `ResourceForm` L279–282 (`noKey` on submit — without a key the create button
is disabled, and on edit the password field is disabled, so no key is ever needed there) and the tags-load error UI; `FoldersPage` delete-failure UI and
`TagsPage` keyboard/expand paths (error handling, not validation).

## Lanes run locally (`lanes.txt`)

- `apps/web`: `pnpm typecheck` ✔, `pnpm lint` ✔ (0 errors; the same 5 warnings as master, all in
  untouched source files), `pnpm test` 63 files / 880 tests ✔, `pnpm test:integration` 46 ✔,
  `pnpm test:a11y` 24 ✔.
- root: `pnpm run test:integration:web` 7 files / 35 tests ✔.
- `scripts/qa/scan-test-data.mjs`: 18 findings, identical count with and without this branch, none in
  the changed files.
- Not run: Playwright e2e (no UI or production change in this card).
