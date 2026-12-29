# Evidence — FE-003d Resource Detail Modal (t_79831815)

Base: `origin/master` 6063850 (includes ADR-010 #187 and `encrypt/decryptResourceSecret` #191).
Round 2 (QA verdict #1331): branch merged with `origin/master` 6d871dd; all results below were re-run on that tree.

## What was built

- `apps/web/src/components/ResourceDetailModal.tsx` (+ `.css`): modal dialog with
  - metadata: name (title), username, URI, password (masked), description, type, created, last updated;
  - **Reveal password**: `GET /api/v1/resources/:id` at click time, then `decryptResourceSecret(vaultKey, resourceId, …)`
    from `@password-manager/crypto/client` (ADR-010 §8 — the web app never calls AES-GCM itself). **Hide password** drops it;
  - copy buttons: **Copy username**, **Copy URI**, **Copy password** (decrypts for the clipboard without rendering it,
    or reuses an already revealed value).
- `apps/web/src/pages/VaultPage.tsx`: a **View** button per row (`aria-haspopup="dialog"`) opens the modal. The existing
  name/Edit links to `/resources/:id` are unchanged (that route is FE-003e's edit form).

## Security behaviour (SEC-001, ADR-010)

- The metadata query keeps plaintext metadata only (`toMetadata` drops `secretCiphertext/Iv/Tag`), so the query cache
  never holds the secret triple and never the plaintext.
- The decrypted password lives in component state only; nothing is written to Web Storage or logged.
- It is dropped on Hide, on close (unmount), and when the session's vault key changes (lock / sign-out / expiry).
  A decryption that completes after the key changed or the modal closed is discarded — for Reveal **and** for
  Copy password (nothing reaches the clipboard).
- Any failure shows one generic message (`Could not decrypt this password.`); a failed fetch shows
  `Could not load the password. Try again.` (ADR-010 §7).
- The revealed value is `translate="no"` and outside any live region.
- Without a vault key (session not opened by a pm-v1 unlock), Reveal and Copy password are disabled with a hint.
- Limit (SEC-001 D6, ADR-010 §8): a JS string cannot be zeroed; the component only drops its references.
- Not done: clearing the clipboard after a delay, or on lock (not in the acceptance criterion; QA follow-up suggestion).

## Round 2 — QA verdict #1331 (Copy password race)

Added to `ResourceDetailModal.test.tsx` (from QA attachment 331, adapted to the spec's helpers, no console output):

- `Copy password: a lock during the decryption puts nothing on the clipboard` — clipboard pre-filled with a sentinel,
  the GET is held, Copy password is clicked, the session locks, then the GET resolves: `writeText` is never called,
  the clipboard still holds the sentinel, no "Password copied." notice, no plaintext in the document.
- `Copy password: closing the modal during the decryption puts nothing on the clipboard` — same, with the modal
  unmounted (as VaultPage does on close) instead of a lock.

Negative control: probe **N1** in `mutation-check.mjs` removes `stillValid(key)` before `copyText` in
`handleCopyPassword`. Result in `mutation-check.txt`: **KILLED — 2 failed | 23 passed (25)**, and the two failing
tests are exactly the two new ones. The source is restored after the probe (`git status` showed no change to
`ResourceDetailModal.tsx` after the run). The production component was not changed in round 2.

## Test results (real runs, this branch, round 2)

- `unit-modal.txt` — `ResourceDetailModal.test.tsx` (25) + `VaultPage.detail.test.tsx` (1): 26/26 pass.
  Real WebCrypto: blobs are produced with the shipped `encryptResourceSecret` under a generated non-extractable
  AES-256-GCM key (usages encrypt/decrypt); only HTTP is stubbed. Includes an axe-core check of the open dialog
  (masked and revealed): 0 violations, 0 incomplete.
- `unit-web-full.txt` — full web unit suite: 48 files, 604 tests pass.
- `mutation-check.txt` — output of `node tests/evidence/t_79831815/mutation-check.mjs` (re-runnable from the repo root):
  8 probes (N1 above, plus plaintext kept after lock, late decryption accepted, secret triple cached,
  Reveal not fetching, raw crypto error shown, translatable value, no focus trap); all 8 killed.
- Also run locally: `pnpm typecheck` (0), `pnpm lint` (0 errors; 6 pre-existing warnings in other files),
  `pnpm test:a11y` (23/23).
- Not run: a real-browser session against a live API (no UI yet to create a resource with an ADR-010 secret;
  FE-003e / BE-RES-2 #193).
