# Evidence — t_e9174224: remove the stale "browser login does not work / no register page" statements

Docs-only change to `README.md` and `docs/development/setup.md`. Every example
value is synthetic (`alice@example.test`). No master password, `authProof`, token
or key appears in this folder.

## What was checked, against which code

Base: `master` at `9f7aaa4` (PR #282 squash-merged, t_3f9b3d90). FE-OPB-1 code is
on `master` since `c587a89`, "feat(web): register + two-step unlock on pm-v1, vault
key unwrapped client-side (t_2d3834a5)".

| Claim in the new text | How it was checked | Result |
|---|---|---|
| The Web UI has `/register`, `/login`, `/unlock` and `/settings/change-password` | `apps/web/src/routes.tsx` at `9f7aaa4` | the four routes exist |
| The login page uses the pm-v1 two-step unlock, no `masterPassword` field | `apps/web/src/pages/LoginPage.tsx` header comment *"Sign-in screen: pm-v1 two-step unlock (FE-OPB-1, t_2d3834a5)"*; `grep masterPassword` on the page gives no match | confirmed in code |
| `apps/web/src/auth/pmV1.ts` calls `@password-manager/crypto/client` | imports at lines 33–39: `deriveClientKeys`, `wrapVaultKey`, `unwrapVaultKey`, `rewrapVaultKey` | confirmed in code |
| The vault key is a non-extractable `CryptoKey`, in memory only | `pmV1.ts` line 366, `SessionProvider.tsx` lines 5, 33–35 and 55 (never `localStorage`, `sessionStorage` or IndexedDB) | confirmed in code comments and types; also in the FE-OPB-1 QA review |
| Browser register works through the Vite dev proxy | live run, see below | HTTP 201, account row created |
| The page shows *"Deriving your encryption key… This can take a few seconds."* | live run, text read from the page during registration | shown |
| Browser sign-in: prelogin, derive, unlock, local unwrap, redirect to `/vault` | live run got as far as prelogin (200); the rest relies on the integration tests below | see the limit below |
| A wrong password and an unknown account show one generic message | integration tests below | pass |
| `POST /auth/change-password` and the change-password page exist | `apps/services/api/src/auth/change-password.ts`, route in `routes.tsx`; commits `9054bfb` (t_b3c518e5) and `f39e806` (t_a2cc6e9c) on `master`; both cards `done` | exist. **Not run** for this change. |

## Live run (2027-01-01, `master` at `9f7aaa4`)

- `pnpm install --frozen-lockfile`, then `DATABASE_URL=./t_e9174224.db pnpm migrate`
  in `apps/services/api`.
- `PORT=3107 DATABASE_URL=./t_e9174224.db pnpm dev`: API on `127.0.0.1:3107`, Web
  UI on `localhost:5173`, with the Vite proxy aimed at the API port.
- In a Chromium automation browser: opened `http://localhost:5173/register` (page
  title *"Create account · Password Manager"*), filled email
  `alice@example.test`, username `alice`, and a random master password generated
  for the run and never printed, then submitted.
- API log: `POST /auth/register` → `statusCode 201`. Afterwards `sqlite3` on the DB
  listed one `users` row with `alice@example.test` / `alice`.
- Opened `/login` and submitted the same credentials. API log:
  `POST /auth/prelogin` → `statusCode 200`.

**Limit.** During the in-browser Argon2id derivation after prelogin, the
automation harness lost its CDP connection to the tab (`no close frame received
or sent`, then `about:blank`). This happened on two attempts. So the browser
`POST /auth/unlock` and the redirect to `/vault` were **not** observed live. The
docs say so explicitly (setup.md verification rows §7.3 and §8 step 5, and the
*Verified* paragraph in §7.3).

## Integration tests relied on for unlock (run at `9f7aaa4`)

```text
pnpm exec vitest run --config tests/integration/web/vitest.config.ts \
  tests/integration/web/pm-v1-register-unlock.integration.test.tsx \
  tests/integration/web/auth-flow.integration.test.tsx

 ✓ tests/integration/web/auth-flow.integration.test.tsx (10 tests)
   ✓ AC-a: … login runs prelogin → client derivation → unlock (no master password on the wire) and redirects to /vault
   ✓ AC-a: … lock navigates to /unlock after clicking the lock button on the vault page
   ✓ AC-a: … re-unlock after lock returns to /vault
 ✓ tests/integration/web/pm-v1-register-unlock.integration.test.tsx (6 tests)
   ✓ FE-OPB-1: pm-v1 registration through the web UI (AC1) > registers with a client-derived A §2.1 body, shows "deriving", and no request carries the master password
   ✓ FE-OPB-1: pm-v1 registration through the web UI (AC1) > a second registration with the same email shows the fixed conflict message
   ✓ FE-OPB-1: pm-v1 two-step unlock through the web UI (AC2, AC3) > signs in with prelogin then unlock; the unwrapped vault key is in memory only and is the account key
   ✓ FE-OPB-1: pm-v1 two-step unlock through the web UI (AC2, AC3) > lock clears the vault key; unlocking again restores it; sign-out clears it
   ✓ FE-OPB-1: pm-v1 two-step unlock through the web UI (AC2, AC3) > a wrong password shows one generic message (no server detail) and leaves no session
   ✓ FE-OPB-1: pm-v1 two-step unlock through the web UI (AC2, AC3) > an unknown account gets the same generic message (prelogin answers with stable fake parameters)

 Test Files  2 passed (2)
      Tests  16 passed (16)
```

Run with Node 22 from `/usr/bin` (`PATH=/usr/bin:/bin:…`), as setup.md §8 step 6
requires.

The FE-OPB-1 QA review and architect sign-off are on card `t_2d3834a5` (QA pass,
ARCH-SIGNOFF AR-6 for PR #185). This change relies on them for behaviour the
live run did not reach.

## Places changed

`docs/development/setup.md`:

- verification table: §7.3 row split from §7.4 and re-verified; §8 step 5 row
  re-verified;
- status table: "Browser login … **Planned** … legacy body … HTTP 400" replaced
  with "Browser register and unlock on pm-v1 … Implemented"; a row added for
  password change on pm-v1 (implemented, not checked by this guide);
- §7.3: the "Browser login does not work on `master` today" block rewritten;
- §8 step 3: "the Web UI does not use pm-v1 yet (FE-OPB-1)" fixed;
- §8 step 5: the expected result is now register, then sign in, then the Vault page;
- troubleshooting: the HTTP 400 `password fields are not accepted (pm-v1)` row now
  points to a Web UI build older than `c587a89`;
- "Planned / not yet available": the FE-OPB-1 and password-change items removed.

`README.md`:

- feature table: API routes gain `POST /auth/change-password`; the Web UI row and
  the client-side key derivation row changed from "not yet on pm-v1" and
  **Planned** to **Implemented**;
- design principles: "Not finished yet" bullet replaced with the Web UI current state;
- architecture diagram: `packages/crypto/client` is no longer *planned*; the
  `WEB → CKDF` edge is solid;
- Quick Start: "The Web UI does not run it yet (FE-OPB-1)" fixed; the "Known
  limitation: browser login does not work" block replaced with browser usage steps.

Grepped `SECURITY.md`, `tests/e2e/**/README.md` and `docs/**` for "FE-OPB-1",
"legacy body" and "no register page": no other stale statement. `README.md` line
252 ("a legacy body 400") describes the API's answer to `curl` and is still true.

## Round 2 (after the QA review, `master` merged at `77dab85`)

`origin/master` (`77dab85`, t_3d558494: required "cannot be recovered"
acknowledgement on `/register`) was merged into the branch (merge, no rebase).

| Change | Source checked | Result |
|---|---|---|
| setup.md §7.3: "Every failed unlock shows one generic message" replaced. Only a wrong password and an unknown account share *"Invalid email or master password."*; lockout (countdown), 429, network (Retry), crypto unavailable and other errors have their own messages | `apps/web/src/auth/MasterPasswordForm.tsx` `AUTH_MESSAGES` and `handleSubmit`; `CRYPTO_UNAVAILABLE_MESSAGE` in `pmV1.ts` | matches the code; the other messages were read, not triggered |
| Register steps (setup.md §7.3 and §8 step 5, README "Use the app in the browser") name Email, Username, Master password, Confirm master password and the acknowledgement checkbox; *Create account* disabled until all are set; redirect to `/login` with *"Account created. Sign in to unlock your vault."* | `apps/web/src/pages/RegisterPage.tsx` (labels, `isSubmitDisabled`, `navigate('/login')`), `MasterPasswordForm.tsx` line 264, `tests/e2e/web/support/fixtures.ts` `ui.register` | matches the code and the E2E fixture |
| Status row "Playwright E2E … does not drive the app yet", §8 step 7 (`3 passed`, "does not start or drive the app") and the Planned item "App-level Playwright E2E flows (QA-002)" | `playwright.config.ts` (six projects, `webServer` API + `vite preview`), `tests/e2e/web/` | rewritten / removed |
| Verification rows §7.3, §8 step 5, §8 step 7 | runs below | updated |

Runs (2027-01-01, merged tree on `77dab85`, Node 22.23.4 from `/usr/bin`):

```text
$ npx playwright test tests/e2e/web/vault.spec.ts --project=web-chromium
  ✓  1 [web-chromium] › tests/e2e/web/vault.spec.ts:17:5 › register → unlock → search → reveal → lock → unlock → reveal (6.1s)
  1 passed (11.8s)

$ npx playwright test --project=chromium
  ...
  ✓  10 [chromium] › tests/e2e/smoke.spec.ts:19:5 › matrix engine launches and renders a DOM (242ms)
  10 passed (10.2s)
```

Not run: the full `pnpm test:e2e` (six projects), `pnpm test:e2e:install` (needs
`sudo`), and the non-401 unlock failure messages in a browser.
