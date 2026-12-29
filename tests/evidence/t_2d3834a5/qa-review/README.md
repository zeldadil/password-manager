# QA review — FE-OPB-1 (t_2d3834a5), PR #185

Reviewer: `qa` profile, review round 1 (artifact lens, then execution). Independent review of the
`frontend` profile's PR; qa wrote none of the reviewed code.

- PR: https://github.com/zeldadil/password-manager/pull/185 (head `55f2cd8261dee8af1fae68d12587e13b50f918b6`,
  OPEN, MERGEABLE, `mergeStateStatus` CLEAN, body contains `Closes t_2d3834a5`).
- Tree under test: a local merge of `origin/master` `8e7c6dd` + PR head `55f2cd8` (merge `84934a0`, no
  conflicts). The PR's base was `e607256`; master gained only the DOC-001e docs commits since then.
- Toolchain: Node v22.23.4, pnpm 9.12.0 (= `packageManager` pin, CI major), `pnpm install --frozen-lockfile`.
- Normative reference: `architecture/adr/ADR-008-auth-protocol-pm-v1.md` on master (Part C > A/B), plus the
  architect decisions on the card (random 32-byte vault key, zeroed after wrapping; non-extractable CryptoKey
  in memory only; password-change re-wrap is out of scope).

## Suites re-run on the merged tree (all exit 0)

| File | Command | Result |
|---|---|---|
| `01-web-unit.txt` | `pnpm --filter ./apps/web run test:unit` (what CI runs) | 41 files, 486 tests passed |
| `01b-web-test-all.txt` | `cd apps/web && pnpm test` (the author's command) | 43 files, 529 tests passed (matches the author's 529) |
| `02-integration-web.txt` | `pnpm run test:integration:web` | 4 files, 24 tests passed, 0 skipped |
| `03-typecheck.txt` | `pnpm typecheck` (all packages) | exit 0 |
| `04-lint.txt` | `pnpm lint` (all packages) | exit 0; apps/web 0 errors, 6 warnings |
| `05-build.txt` | `pnpm --filter ./apps/web run build` | exit 0 |
| `06-a11y.txt` | `pnpm --filter ./apps/web run test:a11y` | 22 tests passed |
| `07-crypto-unit.txt` | `pnpm --filter ./packages/crypto run test:unit` | 110 tests passed |

The emitted `apps/web/dist/assets/argon2-*.wasm` has sha256
`0c2149886c13e4eae4a6ca25ee71d47423c5c8740a874cf04ff816d1b2c901d7`, identical to the pinned
`argon2-browser@1.18.0/dist/argon2.wasm` in `node_modules`.

CI on the PR head (run 52611667723): 11/11 checks pass. The integration job log (job 162803684315) shows
`pm-v1-register-unlock.integration.test.tsx (6 tests)` and the re-enabled `auth-flow` (10) and `rate-limit` (4)
files running in CI; the unit job (162803684281) runs `pmV1.test.ts` (19), `MasterPasswordForm.test.tsx` (8),
`RegisterPage.test.tsx` (8) and `argon2Loader.test.ts` (5). The only stderr in the new file is a React
`act(...)` warning from VaultPage; no secret material.

## Mutation probes (`mutate.py`, results in `mutation-results.json`, per-mutant output in `mutants/`)

Each mutant replaces exactly one snippet (asserted single match), runs 9 focused unit files plus the pm-v1
integration file, then restores the file byte-for-byte; `git status --porcelain` was empty after the run.
Control (M00): all green. No `timed out` failure in any run, so every kill below is the named spec failing.

| Id | Mutation | AC | Result |
|---|---|---|---|
| M01 | registration body gains `masterPassword` | AC1 | killed (unit + integration) |
| M02 | plaintext vault-key buffer not zeroed after wrapping | decision 1 | killed (unit) |
| M03 | `salt` not drawn from the CSPRNG | AC1 | killed (unit) |
| M04 | `verifierSecret` constant instead of CSPRNG | AC1 | killed (unit) |
| M05 | unlock body gains `password` | AC1/AC2 | killed (unit + integration) |
| M06 | no `deriving` phase reported | AC3 | killed (unit + integration) |
| M07 | prelogin `kdfParams` check removed | A §3.1 | killed (unit) |
| M08 | `authProof` buffer not zeroed after serialising (unlock) | none (hygiene) | **survived** |
| M09 | `clear()` keeps the vault key | AC2 | killed (unit + integration) |
| M10 | `login()` ignores the unwrapped vault key | AC2 | killed (unit + integration) |
| M11 | token refresh drops the vault key | AC2 (author's claim) | killed (unit) |
| M12 | `login()` writes to sessionStorage | AC2 | killed (unit + integration) |
| M13 | `login()` opens IndexedDB | AC2 | killed (unit + integration) |
| M14 | sign-out only navigates (no session end) | AC2 | killed (unit + integration) |
| M15 | 401 shows the server text `Invalid credentials` | AC3 | killed (unit + integration) |
| M16 | `/auth/lock` sends `Content-Type: application/json` again | lock fix | killed (integration) |
| M17 | deriving status element never rendered | AC3 | killed (unit + integration) |

16/17 killed; every mutant tied to an acceptance criterion or an architect decision is killed.

## Acceptance criteria

1. **AC1 registration.** `pmV1.ts` draws salt (16 B), verifierSecret (32 B) and the vault key (32 B) with
   `crypto.getRandomValues`, derives with `deriveClientKeys`, wraps with `wrapVaultKey`, zeroes the plaintext
   buffer in a `finally`, and posts exactly the nine A §2.1 fields. Network proof: the integration test routes
   `fetch` to the real Fastify server and checks URL, headers and body of every request against eight
   encodings of the master password (raw, NFC, NFD, JSON-escaped, base64, base64url, hex, URI). M01/M03/M04/M05
   are killed. **Pass.**
2. **AC2 unlock.** `POST /auth/prelogin` then `POST /auth/unlock {identifier, authProof}`, then local
   `unwrapVaultKey`. The result is a non-extractable AES-256-GCM CryptoKey, held only in `SessionProvider`
   state. The integration test proves it is the account key (cross-decryption against the API helper's
   reference unlock). `clear()` resets the state, so lock, sign-out and expire drop it. No storage API is
   called by non-test sources (grep: only comments). M09–M14 are killed. **Pass.**
3. **AC3 tests.** Unit and integration tests run the full flow against the real API with real Argon2id. A 401
   shows one fixed message and the server body is never rendered. The "deriving" status (`role=status`)
   appears during registration and unlock. M06/M15/M17 are killed. **Pass.**

## Non-blocking observations (no follow-up card opened)

- **M08 survivor.** The unlock path's `keys.authProof.fill(0)` is not pinned by any spec. This is not an
  acceptance criterion: the base64 string copy stays in JS memory anyway. Only the code comment claims it.
- **Lint.** The 6 apps/web warnings include `SessionProvider.tsx` `react-hooks/exhaustive-deps` on the
  `useCallback` that reads `state`. Master's `lock` had the same pattern (`[state.accessToken, …]`), so the
  author's "all already on master" claim is consistent with the code. 0 errors.
- **WebKit** was not run by the author's real-browser script (missing host libraries). The CI `e2e` job
  installs WebKit but has no register/unlock spec. Mobile Safari risk is carried by `t_bf583105` (ADR-008 C §7).
- **CSP.** `argon2Loader.ts` injects the same-origin glue script and instantiates WASM. No CSP exists in the
  repo today. When one is added it will need `script-src 'self'` and `'wasm-unsafe-eval'`. Noted for whoever
  adds the CSP; not in this card's scope.
- **No master-password strength policy**: nothing in ADR-008 or SEC-001 specifies one (author's open point).

## Reproduce

`run-suites.sh` and `mutate.py` expect a clone named `rv` next to them, detached at the merge of
`origin/master` and `pull/185/head`, with `pnpm install --frozen-lockfile` done. `mutsum.py` prints the
mutation table from `mutation-results.json` and the per-mutant files.
