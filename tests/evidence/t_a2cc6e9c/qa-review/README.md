# QA review - t_a2cc6e9c (FE-OPB-2) - PR #189

Reviewer: qa (review run 2423), round 1 (artifact lens, plus re-execution).
Reviewed head: 96a2127fdd38a614e7a5cfc4b3102de25d73a25d (PR #189, OPEN, CLEAN/MERGEABLE).
Base: origin/master c587a8995ffed68dcdcfc8e054b150d7a84ee36a (= the PR parent, so head == master+PR).
Toolchain: Node v22 (CI major), pnpm 9.12.0 (packageManager pin), `pnpm install --frozen-lockfile`.
Clone: fresh `git clone` + `git fetch origin pull/189/head`, not the implementer's checkout.

## 1. Re-executed checks (all on the reviewed head)

| Check | Command | Result |
|---|---|---|
| crypto unit | `cd packages/crypto && npx vitest run` | 4 files, 119 passed |
| web unit (CI scope) | `cd apps/web && pnpm run test:unit` | 43 files, 510 passed |
| new integration spec | `npx vitest run --config tests/integration/web/vitest.config.ts tests/integration/web/pm-v1-change-password.integration.test.tsx` | 3 passed |
| all web integration | `pnpm run test:integration:web` | 5 files, 27 passed |
| a11y route sweep | `cd apps/web && pnpm run test:a11y` | 23 passed (incl. /settings/change-password) |
| typecheck | `pnpm -r run typecheck` | rc 0 |
| lint | `cd apps/web && pnpm run lint` | rc 0, 0 errors, 6 warnings (pre-existing files/rules; SessionProvider:177 `state` dep is the pre-existing endSession dep) |
| build | `cd apps/web && pnpm run build` | rc 0 |
| secret scan | `gitleaks detect --log-opts origin/master..HEAD` and `--no-git` on tests/evidence/t_a2cc6e9c | no leaks found (both) |

Transcript digests (sha256, files in this directory's `out/`):
- 01-crypto-unit.txt 10ddfe3eead11967792ff5511c45c87ad37c5d570ec79be27a671f23a2fcaed8
- 02-web-unit.txt f9197c58e95716073ba28f5d1aa74595373c0a3c1b210ae2048822ddb4a0a246
- 03-web-integration-change-pw.txt fdad7a22df1f1a3b0c58a64a09a9777039f72b42562b4c68d119301bb90ec88d
- 04-web-integration-all.txt 58bd911e8b6ffa179512edd05897f563d200727db031550dffda15a88cf4ea18
- 05-web-a11y.txt 5b99b013f82ba29a573c60560692aacc3586ca1fd49bce3f0ad200b35e1ae8a9

CI (run 52622992770, pull_request, success, 11/11 checks): the new specs really ran in CI.
- job `unit` log (sha256 a6444957ff3f92200ff3c6bf00ec9c5f44b78f9a6e1950957c1b0351340bf3ee): `client-derivation.test.ts (49 tests)`, `ChangePasswordPage.test.tsx (11 tests)`, `changePassword.test.ts (10 tests)`.
- job `integration` log (sha256 5680f19edc3e8c49a8db046a839f7e62900b5f820e712c194d922807309b5d3c): `pm-v1-change-password.integration.test.tsx (3 tests)`. Its stderr lines are React act() warnings only, no secret.

## 2. Acceptance criteria -> evidence (read in code, then proven by tests)

AC1 (client-side derivation, re-wrap, single C §6 request, no password/key on the wire)
- `changeMasterPassword` (apps/web/src/auth/pmV1.ts): prelogin -> deriveClientKeys(old pw, salt, current verifierSecret) -> NEW 32-byte CSPRNG verifierSecret -> deriveClientKeys(new pw, SAME salt, new secret) -> rewrapVaultKey(old vaultKey, new vaultKey, wrapped) -> ONE POST /auth/change-password with exactly the 7 C §6 fields. Matches ADR-008 B §1-§3, C §5, C §6 and the architect decision on this card.
- `rewrapVaultKey` (packages/crypto): AES-256-GCM decrypt under old key, encrypt under new key with a fresh 12-byte IV, plaintext zeroed in `finally`, one opaque error with no cause. WebCrypto only. The three tests the architect required are present (round trip, old key refused after rotation, altered tag refused).
- Unit (real Argon2id/HKDF/AES-GCM) + integration (real API, real SQLite): body keys and sizes 32/32/32/32/12/16, oldAuthProof == registered proof, newAuthProof reproduced independently from new pw + same salt + new secret, new wrapped record opens under the new password to the same functional key, both passwords absent from every request in 6/8 encodings, the 200 reply is {id,email,username,kdfParams}. Keys: every key is a non-extractable CryptoKey; the only binary fields sent are proofs, the new secret and ciphertext (the ciphertext is shown to be ciphertext by the unwrap test).

AC2 (session closed, tokens revoked server-side, back to unlock with the new password)
- `endAfterPasswordChange` = navigate('/unlock', state passwordChanged) then clear(), no /auth/lock.
- Integration: after the change the app is on /unlock with the role=status notice, session tokens/vaultKey/account are null, OLD refresh token -> 401 on /auth/refresh, OLD access token -> 401 on /api/v1/resources, UI unlock with the NEW password yields the same vault key, the old password gets 401.

AC3 (tests: happy path, wrong old password with generic 401, basic form a11y)
- Happy path: unit, page and integration tests.
- Wrong old password: detected locally (AES-GCM tag) -> generic "The current master password is incorrect.", only the prelogin is sent; a REAL server 401 (account locked through the shared counter) shows the same message and never the server text. See condition 2 for the lockout consequence.
- a11y: axe on idle + error states (0 violations, 0 incomplete), labels, autocomplete current-password/new-password, aria-invalid + aria-describedby, focus moved, aria-busy; route sweep includes the new route.

## 3. Mutation testing

Implementer's 14 mutants (M1-M14) define what they examined; I ran 14 different ones
(`qa-mutate.mjs`, each pattern asserted to match exactly once, file restored byte for byte, `git status --porcelain` empty afterwards).

| Id | Mutation | Result |
|---|---|---|
| Q1 | new keys derived with a random salt | KILLED (3 failed) |
| Q2 | newAuthProof taken from the OLD keys | KILLED (2 failed) |
| Q3 | token refresh drops the account context (`account ?? null`) | SURVIVED (web 553/553, integration 27/27) |
| Q3b | same, integration suite | SURVIVED |
| Q4 | clear() keeps the account context | KILLED |
| Q5 | confirmation mismatch not checked | KILLED (3 failed) |
| Q6 | no passwordChanged nav state | KILLED |
| Q7 | after change go to /login instead of /unlock | KILLED (2 failed) |
| Q8 | non-2xx change reply not checked | KILLED |
| Q9 | rewrap seals under the OLD key | KILLED (3 failed) |
| Q10 | derived vaultKey without `decrypt` usage | KILLED (2 failed) |
| Q11 | proof zeroed before the body is built | KILLED (4 failed) |
| Q12 | wrong identifier in the body | KILLED (4 failed) |
| Q13 | /unlock "password changed" notice hidden | KILLED |

12/14 killed; Q3/Q3b are one surviving behaviour. No failure was a timeout.
Q3 is not an equivalent mutant: `qaProbe.refreshKeepsAccount.test.tsx` (render SessionProvider with
`authenticatedTestSession()`, stub /auth/refresh 200, call extend(), assert `account` unchanged) passes
on the head and fails under Q3 ("expected null to deeply equal {...}") - transcript `out/qa-probe-run.txt`.
The head behaviour is correct; it is only unpinned. -> condition 1.

## 4. Security review notes

- No console/log call, no browser storage write, no error `cause` added in non-test sources (grep of the diff).
- The session now holds `account = {identifier, wrappedVaultKey}`: ciphertext + email, React state only, cleared with the vault key (Q4 killed pins the clearing).
- `decrypt` usage added to the derived vaultKey (non-extractable); only the wrapped vault key is encrypted under it, so the extra usage widens nothing else.
- Evidence dir: gitleaks clean; no 32-byte base64 value, no password literal in browser/*.json.
- Sibling check: ADR-008 B §2 is the only definition of the re-wrap in architecture/ and docs/; implementation matches it.

## 5. Conditions (non-blocking, tracked)

1. t_be545e32 (frontend, triage): pin "token refresh keeps the account context" (surviving mutant Q3).
2. t_09a57d85 (architect, triage): decision - a wrong current password is rejected locally and never reaches the server lockout (ADR-008 B §1 "same lockout rules" vs the single C §6 request); secondary note on the ambiguous outcome when the 200 reply is lost after the server committed.

Bounded caveats (not conditions): WebKit real-browser run not done by the implementer (host libs); no new-password strength rule (no spec).
