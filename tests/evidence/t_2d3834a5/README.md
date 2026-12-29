# Evidence — t_2d3834a5 (FE-OPB-1): web register + unlock on pm-v1

Branch `frontend/t_2d3834a5-web-register-unlock-pm-v1`. Every file in this
folder is the real output of a command run on that branch on 2026-12-29 (local
machine, Node 22.23.4). Nothing here is hand-written except this README.

Normative reference: `architecture/adr/ADR-008-auth-protocol-pm-v1.md` (Part C
overrides A and B) and the architect decisions on the card (vault key = 32 random
bytes drawn once at registration, zeroed after wrapping; after unlock only the
non-extractable CryptoKey is kept, in memory).

## Files

| File | Command | Result |
|---|---|---|
| `01-web-unit.txt` | `cd apps/web && pnpm test` | 43 files, 529 tests passed |
| `02-web-unit-feopb1-verbose.txt` | the 4 new unit files, verbose | 40 tests passed |
| `03-web-integration.txt` | `pnpm test:integration:web --reporter=verbose` (repo root) | 4 files, 24 tests passed, 0 skipped |
| `04-typecheck.txt` | `cd apps/web && pnpm typecheck` | exit 0 |
| `05-lint.txt` | `cd apps/web && pnpm lint` (eslint + prettier --check) | exit 0; 6 warnings, all already on master |
| `06-build.txt` | `cd apps/web && pnpm build` | exit 0; emits `argon2-*.wasm` + `argon2-*.js` |
| `07-a11y.txt` | `cd apps/web && pnpm test:a11y` | 22 tests passed |
| `browser-check.mjs` | real-browser check script (below) | — |
| `browser/chromium-*`, `browser/firefox-*` | `node tests/evidence/t_2d3834a5/browser-check.mjs <engine> tests/evidence/t_2d3834a5/browser` against the **built** app | PASS, PASS |
| `browser/dev-server-chromium-browser-check.json` | same script against `vite` dev server | PASS |

Before this branch the web integration run was 13 passed + 5 skipped. The 5
skipped tests (`auth-flow` AC-a ×3, `rate-limit` UI countdown ×2) were left by
BE-OPB-5 for this card. They are re-enabled and pass, now against the pm-v1 API
with a real client derivation.

## Acceptance criteria → proof

**AC1 — registration.** `salt` (16 B) and `verifierSecret` (32 B) come from
`crypto.getRandomValues`. The keys are derived with `deriveClientKeys` from
`@password-manager/crypto/client`. The A §2.1 body is sent. No request contains
the master password.

- `apps/web/src/auth/pmV1.test.ts` uses REAL crypto. It checks:
  - the exact A §2.1 key set and byte sizes;
  - that `getRandomValues` draws 16/32/32 bytes;
  - that the 32-byte vault-key buffer is all zeros after wrapping;
  - that an independent re-derivation reproduces `authProof`, and that the wrapped key unwraps to the drawn key.
- The network check looks for the password in every request URL, header and body. It tries several forms: raw, NFC, NFD, base64, hex and URI-encoded.
- The same network check runs against the real API in `tests/integration/web/pm-v1-register-unlock.integration.test.tsx`, through the UI.
- The real-browser runs (`browser/*-browser-check.json`) record `requestsWithMasterPassword: []`.

**AC2 — two steps; vault key in memory only.** The client sends
`POST /auth/prelogin`, then `POST /auth/unlock` with exactly
`{ identifier, authProof }`. It unwraps the key locally with `unwrapVaultKey`
and stores the non-extractable CryptoKey in `SessionProvider` state.

- Integration: the call sequence is `prelogin 200 → unlock 200`.
- The key in the session is an AES-256-GCM `CryptoKey` with `extractable: false`, and `exportKey` rejects.
- It is the account's real key: a ciphertext made with it decrypts under the key from the API helper `clientUnlock()`.
- Storage spies stay at zero during the whole flow: `Storage.prototype.setItem`, a stubbed `indexedDB.open`, and `localStorage` / `sessionStorage` lengths.
- In real browsers, `localStorage`, `sessionStorage` and `indexedDB.databases()` are all empty.
- The key is cleared by lock (header button) and by sign-out (user menu). Sign-out now calls `SessionProvider.signOut()`; before this branch it only navigated. A token refresh keeps the key (`MasterPasswordForm.test.tsx`).

**AC3 — unit + integration tests; generic 401; "deriving" state.**

- On a wrong password, the UI shows `Invalid email or master password.` and never displays the server body `{"error":"Invalid credentials"}`. This is checked in unit, integration and both real browsers.
- The "deriving" status (`role="status"`) is asserted visible in unit, integration and both browsers. The screenshots `*-1-register-deriving.png` show it.
- `chromium-3-unlock-deriving.png` was taken just after the status was confirmed visible. Chromium's derivation is fast, so that frame already shows the next phase ("Signing in..."). The visibility itself is asserted by Playwright's `waitFor({ state: 'visible' })`.

## Decisions and findings worth a reviewer's eye

1. **Paint before Argon2id.** `argon2-browser` runs on the main thread and blocks it once its WASM is loaded. Without a yield, the "deriving" status never rendered on the second and later derivations; the integration test caught this. `pmV1.ts` now waits one animation frame plus one macrotask after entering `deriving` and before calling `deriveClientKeys`. This changes no crypto.
2. **argon2-browser in a Vite build.** `lib/argon2.js` has fallback `require('../dist/argon2.wasm' | '../dist/argon2.js')` branches. They break the Rolldown build (`REQUIRE_TLA`). The app installs the library's documented hooks (`loadArgon2WasmBinary`, `loadArgon2WasmModule`) in `src/crypto/argon2Loader.ts`, called from `main.tsx`. `vite.config.ts` aliases only those two relative specifiers to an empty stub. The emitted `argon2-*.wasm` and `argon2-*.js` are byte-identical (`cmp`) to the pinned `argon2-browser@1.18.0` `dist/` files that the Playwright conformance spec checks.
3. **Package wiring.**
   - `packages/crypto/package.json` gains the export `./kdf-params`, so the browser can import `KDF_PARAMS` without the Node-only index.
   - `apps/web` depends on `@password-manager/crypto` (workspace) and `argon2-browser` `1.18.0`, the same exact pin as packages/crypto.
   - `apps/web/tsconfig.app.json` switches `moduleDetection` from `force` to `auto`. Under `force`, the crypto package's ambient `declare module 'argon2-browser'` script becomes an invalid augmentation (TS2665). Every web source file already has an import or export, so nothing else changes.
4. **Pre-existing bug fixed: `/auth/lock` always answered 400.** `postLock` and `useLock` sent `Content-Type: application/json` with no body, and Fastify rejects that. Checked against the real API with `curl`: with the header the answer is 400, without it 401 (bad token) or 200. The session was therefore never revoked server-side on lock. This card's sign-out relies on that call, so the header was dropped. The browser runs now show `POST /auth/lock 200`.
5. **Not done here (out of scope / needs a decision):**
   - No master-password strength policy was added at registration, since none is specified. The form only requires a non-empty password and a matching confirmation.
   - The typed master password is a JS string in React state. It is cleared from state after success or failure, but a string cannot be wiped from memory.
   - WebKit was not run locally: the host lacks the GTK/GStreamer libraries (`browserType.launch` error). It is covered by the CI `e2e` job's conformance spec only, not by this flow.
   - Password-change re-wrap is FE-OPB-2 (t_a2cc6e9c), as the architect decided.
