# Evidence — FE-OPB-2 (t_a2cc6e9c): web change-password page on pm-v1

Normative reference: `architecture/adr/ADR-008-auth-protocol-pm-v1.md` (Part C
overrides A and B), the architect decision on t_a2cc6e9c (re-wrap with a
dedicated `rewrapVaultKey`) and the server contract posted by backend
(BE-OPB-6, t_b3c518e5, PR #186, merged).

Every file below is the real output of the command shown. The commands ran on
branch `frontend/t_a2cc6e9c-web-change-password-pm-v1`, based on `origin/master`
`c587a89`. Toolchain: Node v22.23.4, pnpm 9.12.0, frozen lockfile.

| File | Command | Result |
|---|---|---|
| `01-crypto-client-derivation-verbose.txt` | `cd packages/crypto && npx vitest run --reporter=verbose tests/client-derivation.test.ts` | 49 passed (9 new `rewrapVaultKey` tests) |
| `02-web-unit-new-and-touched-verbose.txt` | `cd apps/web && npx vitest run --reporter=verbose src/auth/changePassword.test.ts src/pages/ChangePasswordPage.test.tsx src/routes.test.tsx src/routes.guards.test.tsx` | 4 files, 54 passed |
| `03-root-test-unit.txt` | `pnpm test:unit` (repo root, what CI runs) | crypto 119, web 510, api 929 — all passed |
| `04-web-integration-verbose.txt` | `pnpm test:integration:web --reporter=verbose` | 5 files, 27 passed (3 new) |
| `05-root-test-integration.txt` | `pnpm test:integration` (repo root, what CI runs) | web 43 + api 929 + web-integration 27 — all passed |
| `06-typecheck.txt` | `pnpm typecheck` | exit 0 |
| `07-web-lint.txt` | `cd apps/web && pnpm lint` (eslint + prettier --check) | exit 0; 6 warnings — the same 6 (same files, hooks and rules) as FE-OPB-1's `05-lint.txt`, none in new files |
| `08-web-build.txt` | `cd apps/web && pnpm build` | exit 0 |
| `09-web-a11y.txt` | `cd apps/web && pnpm test:a11y` | 23 passed (22 before; the new route is swept) |
| `mutate.mjs`, `mutation-run.txt`, `mutation-results.json` | `node tests/evidence/t_a2cc6e9c/mutate.mjs "$PWD" tests/evidence/t_a2cc6e9c/mutation-results.json` | 14 / 14 mutants killed, tree restored |
| `browser-check.mjs`, `browser/*` | real-browser run against the **built** app (below) | Chromium PASS, Firefox PASS |

`pnpm test` in `apps/web` (all web specs, including the real-crypto ones):
45 files, 553 tests passed (FE-OPB-1's evidence, `tests/evidence/t_2d3834a5/01-web-unit.txt`, records 529).

## What was built

1. **`rewrapVaultKey(oldVaultKey, newVaultKey, wrapped)`** in
   `packages/crypto/src/client-derivation.ts`, exactly as the architect decided:
   AES-256-GCM decrypt under the old key, AES-256-GCM encrypt under the new key
   with a fresh 12-byte CSPRNG IV, the intermediate buffer zeroed in a `finally`
   before returning. WebCrypto only. One opaque error on failure (no `cause`).
   - The derived `vaultKey` gains the `decrypt` usage, which `rewrapVaultKey`
     needs (it stays non-extractable). The confinement test and the module-surface
     test are updated to match.
   - `wrapVaultKey` now zeroes its internal plaintext copy as well (shared
     `sealVaultKey` helper).
2. **`changeMasterPassword`** in `apps/web/src/auth/pmV1.ts`: prelogin, then the
   OLD keys (oldAuthProof + old vaultKey), then a NEW 32-byte CSPRNG
   verifierSecret and the NEW keys from the new password with the same salt
   (B §2, C §5), then `rewrapVaultKey`, then ONE `POST /auth/change-password`
   with the seven C §6 fields. Both proofs are zeroed after serialisation.
3. **`/settings/change-password`** page (`ChangePasswordPage.tsx`), linked from
   Settings: current / new / confirm fields, a "deriving" status, one fixed
   message per error kind. On success: `session.endAfterPasswordChange()` drops
   tokens, vault key and account context locally (no `/auth/lock`: the server
   already revoked every token), then goes to `/unlock`, which shows
   "Master password changed. Unlock with your new master password."
4. **Session account context.** To re-wrap, the client needs the wrapped vault
   key and the identifier. `unlockAccount` now also returns them (the wrapped
   record exactly as `/auth/unlock` returned it — ciphertext, not key material),
   and the session keeps them in React state only, with the same lifetime as
   the vault key (cleared on lock, sign-out, expire, password change). Nothing
   is written to localStorage, sessionStorage or IndexedDB (tested).

## Acceptance criteria → proof

**AC1 — client-side derivation, re-wrap, the single C §6 request; no password
or key on the wire.**

- `apps/web/src/auth/changePassword.test.ts` (REAL Argon2id/HKDF/AES-GCM):
  - the call sequence is `prelogin` then `change-password`, nothing else;
  - the body has exactly the seven C §6 keys with sizes 32/32/32/32/12/16;
  - `oldAuthProof` equals the registered proof (old password);
  - `newVerifierSecret` is a fresh `getRandomValues` draw, different from the old one;
  - `newAuthProof` is reproduced independently from the new password, the same
    salt and the new secret;
  - the new wrapped record opens under the new password to the SAME functional
    vault key (AES round trip both ways), and no longer opens under the old one;
  - no request contains either password (raw, NFC, NFD, base64, hex, URI).
- `tests/integration/web/pm-v1-change-password.integration.test.tsx`, against the
  real API through the UI: the same body checks, the 200 reply is exactly
  `{ id, email, username, kdfParams }`, and every recorded request (URL, headers,
  body) is free of both passwords in 8 encodings.
- Keys cannot be on the wire by construction: every derived or unwrapped key is a
  non-extractable `CryptoKey`; the only binary values sent are the proofs, the new
  verifierSecret and the re-wrapped (encrypted) vault key.

**AC2 — on success the session is closed and the user goes back to unlock with
the new password.**

- Integration test: after the change the app is on `/unlock` with the notice;
  the session has no access token, refresh token, vault key or account context.
  The OLD refresh token gets 401 from `/auth/refresh` and the OLD access token
  gets 401 from `/api/v1/resources` (server-side revocation, B §5). Unlocking
  through the UI with the NEW password works and yields the same vault key; the
  old password gets 401.
- `ChangePasswordPage.test.tsx`: no `/auth/lock` call after the change, session
  emptied, `/unlock` notice rendered as `role=status`.

**AC3 — tests: happy path, wrong old password (generic 401), basic form a11y.**

- Happy path: above (unit, integration and real browser).
- Wrong old password, two ways:
  - **Locally detected.** With a wrong current password, `rewrapVaultKey` fails on
    the AES-GCM tag of the wrapped vault key BEFORE anything is sent. The UI shows
    the generic message "The current master password is incorrect.", and only the
    prelogin went out (unit, integration, browser).
  - **Real server 401.** The account is locked by 5 failed unlocks (the counter is
    shared with change-password, B §1). A change with the correct current password
    then gets the real `401 { "error": "Invalid credentials" }`. The UI shows the
    same generic message and never the server text; the session is kept
    (integration). A mocked 401 is also covered in the unit and page tests.
- Accessibility: `ChangePasswordPage.test.tsx` runs axe on the idle and the error
  state (0 violations, 0 incomplete). It also checks labels, `type=password`,
  `autocomplete` (`current-password` / `new-password`), `required`,
  `aria-invalid` + `aria-describedby` linking the error to its field, focus moved
  to that field, `aria-busy` while working, and the `role=status` deriving
  message. The route axe sweep (`09-web-a11y.txt`) now includes
  `/settings/change-password`.

## Mutation probes (`mutation-results.json`)

14 / 14 killed. Each probe changes one line, runs the named spec, and restores
the file. `git status` was identical before and after the run.

- M1: old password added to the body.
- M2: old verifierSecret reused.
- M3: re-wrap failure not mapped to the generic error.
- M4: request sent even when the re-wrap fails.
- M5: new record wrapped under the old key.
- M6: `/auth/lock` called after the change.
- M7: session not ended on success.
- M8: fields kept after a failure.
- M9: server text shown.
- M10: error not linked to its field.
- M11: re-wrap plaintext not zeroed.
- M12: re-wrap reuses the old IV.
- M13: re-wrap error leaks its cause.
- M14: account context not stored at unlock.

## Real browser (`browser/`)

Setup:

- API: `DATABASE_URL=<scratch>/feopb2-browser.db pnpm migrate`, then
  `PORT=3927 pnpm start` on a fresh SQLite.
- Web: `API_PROXY_TARGET=http://127.0.0.1:3927 npx vite preview --port 4927`
  serving the built app.
- Run: `node tests/evidence/t_a2cc6e9c/browser-check.mjs <engine> tests/evidence/t_a2cc6e9c/browser`.

Flow: register, sign in, Account menu, Settings, "Change master password",
wrong current password, real change, `/unlock` with the notice, unlock with the
new password, vault. Results (both engines, `*-browser-check.json`):

- `derivingStatusSeen: true` — a DOM observer saw the deriving status render;
- the wrong current password sent only `/auth/prelogin 200`;
- the real change sent `/auth/prelogin 200` then `/auth/change-password 200`,
  with the seven C §6 fields, and no `/auth/lock`;
- `requestsWithMasterPassword: []`; localStorage and sessionStorage both empty;
- no console errors.

The request log keeps field names and decoded byte sizes only. No proof, secret
or token value is saved.

Screenshots: `1-change-form`, `2-wrong-current`, `3-unlock-after-change`,
`4-vault-new-password`. There is no screenshot of the deriving state: argon2-browser
blocks the main thread, so every capture tried landed after the derivation and
showed the final state. The DOM observer is the proof instead. **WebKit was not
run**: this host lacks its system libraries.

## Points for the reviewer

1. **A wrong current password never reaches the server.** The architect's
   re-wrap needs the old `vaultKey` before the single C §6 request can be built.
   A wrong current password therefore fails locally, on the AES-GCM tag, and no
   request is sent. Consequence: such attempts do not increment the server lockout
   counter (B §1 "same lockout rules as unlock"). Someone who can do this already
   holds an unlocked session, and so the in-memory wrapped record. Each guess
   still costs one full Argon2id. The UI shows the same message as a server 401.
   Flagged for architect; nothing was invented to work around it.
2. **`decrypt` usage added to the derived `vaultKey`** (packages/crypto), which
   `rewrapVaultKey` requires. The key stays non-extractable.
3. **Session account context** (identifier + wrapped ciphertext from the unlock),
   memory only, same lifetime as the vault key. This is where the client gets the
   `wrapped` argument of `rewrapVaultKey`. ADR-008 does not say where it comes
   from, and `/auth/unlock` is the only endpoint that returns it.
4. Not done (no spec): no new-password strength policy, and no rule against
   reusing the current password. The protocol accepts both, and B §3 still rotates
   the verifierSecret.
