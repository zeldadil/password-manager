# Evidence — t_ee73a91a (BE-OPB-5): `POST /auth/unlock` on pm-v1

Normative reference: `architecture/adr/ADR-008-auth-protocol-pm-v1.md`, Part A §3.2, §3.3, §4.3, §6; Part C §8
prevails (no server-side derivation, `unlockVaultKey()` never called, `burnDummyKdf()` removed). All data is
synthetic: random proofs and register bodies generated at test time, `.test` domains, RFC 5737 TEST-NET addresses.
No crypto construction was added: the server computes one HMAC-SHA256 and one `timingSafeEqual` from `node:crypto`,
and the test helper only calls the merged pm-v1 client (`@password-manager/crypto/client`, BE-OPB-1).

## What was built

| File | Role |
|---|---|
| `apps/services/api/src/auth/unlock.ts` | Route rewritten: A §3.2 steps 1–6 in one synchronous transaction, wrapped vault key returned as stored |
| `apps/services/api/src/auth/unlock-body.ts` | Strict body validation (`identifier`, `authProof`: standard padded base64, exactly 32 bytes) |
| `apps/services/api/src/auth/prelogin.ts` | Lookup predicate and email-first pick exported (`identifierMatch`, `pickIdentifiedUser`) so prelogin and unlock resolve the same account |
| `apps/services/api/tests/helpers/pm-v1-register.ts` | `legacyUnlockCompatRegisterBody()` removed; `syntheticAccount()`, `derivedAccount()` (real client derivation), `clientUnlock()` (prelogin → derive → unlock → local unwrap) |
| `apps/services/api/tests/helpers/test-server.ts` | Temp migrated DB + server, for the new suites |
| `apps/services/api/vitest.config.ts` | `setupFiles`: the argon2-browser Node loader from `packages/crypto` (needed by `derivedAccount`) |

## Acceptance criteria → evidence

| AC | Tests | Output |
|---|---|---|
| AC1 order of A §3.2: lookup, lockout, `HMAC-SHA256(serverSalt, authProof)`, `timingSafeEqual` | `unlock-security.test.ts`: "wrong proof: one HMAC-SHA256 keyed with the stored serverSalt, one timingSafeEqual against verifierHash"; "locked account: nothing is compared" | `unlock-suites-verbose.txt` |
| AC1 unknown account: random salt and target, same computation shape | `unlock-security.test.ts`: "unknown account: one HMAC-SHA256 with a random 32-byte salt, one timingSafeEqual against a random 32-byte target" (exactly two `randomBytes(32)`), "the random salt and target differ on every request" | `unlock-suites-verbose.txt` |
| AC1 one 401 body `{ "error": "Invalid credentials" }` | `unlock.test.ts`: "unknown account → same status, same bytes, same content-type as a wrong proof"; `wrong-password.test.ts`: "lockout is not observable: locked, wrong proof and unknown account answer identically" (same bytes and same header set) | `unlock-suites-verbose.txt` |
| AC1 lockout after 5 failures for 15 min | `wrong-password.test.ts`: constants, "4 consecutive failures do not lock", "the 5th failure locks the account for 15 minutes (DB state)", "while locked: …" (×2), "concurrent wrong attempts cannot slip past the threshold" (12 parallel → exactly 5) | `unlock-suites-verbose.txt` |
| AC2 tokens + wrapped vault key, never unwrapped server-side | `unlock.test.ts`: "full client flow: prelogin → derive → unlock → client unwraps its own vault key" (real Argon2id/HKDF; the unwrapped key equals the registered one), "returns the wrapped vault key exactly as registered/stored", "200 body has exactly the A §3.2 fields, in order" | `unlock-suites-verbose.txt` |
| AC2 `unlockVaultKey()` / `burnDummyKdf()` gone (C8), test by mock and grep | `unlock-security.test.ts`: spies on `unlockVaultKey`, `deriveVaultKey`, `registerMasterPassword` never called (success, wrong, unknown, locked); static scan of every `src/**/*.ts` (comments stripped) for those names, `burnDummyKdf` and Argon2 imports | `unlock-suites-verbose.txt` |
| AC3 success, wrong authProof, unknown account, lockout, return to normal | `unlock.test.ts` (27), `wrong-password.test.ts` (13): "return to normal: refused 1 s before expiry, accepted after expiry, counter reset", "after expiry a wrong proof counts from 1 again", "after expiry, 5 new failures lock again" | `unlock-suites-verbose.txt` |
| AR-2 authProof never logged | `unlock-security.test.ts`: whole log capture since `createServer`, trace level, base64 / hex / base64url of 5 proofs (200, 401, unknown, 400 wrong size, 400 forbidden field) | `unlock-suites-verbose.txt` |

## Legacy password-based unlock tests — removed or rewritten (AC3)

`tests/auth/unlock.test.ts` (BE-002b, 12 tests) — file rewritten for pm-v1 (27 tests):

| Old test | Now |
|---|---|
| AC1: accepts master password, runs KDF, decrypts vault key — returns 200 | Rewritten: "full client flow …" (client derives and unwraps; the server runs no KDF) |
| AC2: access token is a valid JWT with 15-minute expiry | Rewritten, same name |
| unlocks with username instead of email | Rewritten: "identifier may be the username" |
| returns 401 for wrong master password | Rewritten: "wrong master password (real derivation) → 401" + "wrong authProof (random 32 bytes) → 401" |
| returns 401 (generic error) for unknown email / unknown username | Rewritten: "unknown account → same status, same bytes, same content-type as a wrong proof" |
| returns 400 when neither email nor username is provided | Rewritten: 400 table ("identifier not a string", "identifier blank", "unknown extra field") |
| returns 400 for password shorter than 8 characters | Removed: no password on the wire; replaced by authProof size/encoding 400s |
| returns 400 when masterPassword is missing | Removed; inverted: a `masterPassword` field is now rejected (400 "legacy { masterPassword, email } body") |
| returns 401 (generic error) when both email and username are incorrect | Removed: one `identifier` field; covered by the unknown-account test |
| response does not leak salt, ciphertext, iv, or tag | Rewritten: "the response carries no verifier or KDF material" (the wrapped vault key IS returned now, A §3.2) |
| issue a different refresh token on each unlock attempt | Rewritten: "each unlock creates a session and a refresh token row, with a fresh refresh token" |

`tests/auth/wrong-password.test.ts` (BE-002e, 16 tests) — file rewritten as the pm-v1 lockout suite (13 tests):

| Old test | Now |
|---|---|
| SAME 401 for wrong password as for unknown user; 401 (not 404) for unknown user; response shape consistent across all error scenarios | Rewritten: `unlock.test.ts` unknown-account test + "lockout is not observable …" |
| allows up to 4 wrong passwords; 5th triggers lockout; lockout blocks the correct password; persists across email/username; unknown user during lockout identical | Rewritten with authProof (5 tests in this file) |
| failed-attempts counter resets after successful unlock | Rewritten: "a success resets the counter …" |
| AC2: unlock response never contains master password; master password is not stored in the database | Removed: the master password never reaches the server (no field accepted); replaced by "unlock … never stores authProof" (`unlock.test.ts`) and the log test |
| AC2: successful unlock response never contains vault key material | Removed: A §3.2 now returns the wrapped key on purpose; `unlock.test.ts` checks it is returned exactly as stored and that no verifier/KDF material is |
| AC2: error response never contains vault key material or password | Rewritten: 401 body is exactly `{ "error": "Invalid credentials" }` |
| AC1: non-existent user triggers dummy KDF burn | Removed (C8: `burnDummyKdf()` removed); replaced by the unknown-account shape tests in `unlock-security.test.ts` |
| successful unlock works with correct password (fresh user) | Rewritten: "4 consecutive failures do not lock; the correct proof still works" |
| missing identifier returns 400 | Rewritten: 400 table in `unlock.test.ts` + `unlock-body.unit.test.ts` |

`tests/auth/security.test.ts` (BE-002h) — 11 unlock tests removed, moved to the pm-v1 suites; the 2 JWT timing
tests, token replay, JWT alg-confusion and log-redaction sections are kept (tokens now obtained with a pm-v1 body):

| Removed test | Now |
|---|---|
| wrong password and unknown user return identical 401; error message never contains user-enumeration signals | `unlock.test.ts` unknown-account test (byte-identical body) |
| non-existent user returns 401 (not 404) — dummy KDF burn path | `unlock-security.test.ts` unknown-account shape tests |
| allows 4 wrong; 5th returns 401; correct password rejected during lockout; username lookup blocked; unknown user during lockout identical | `wrong-password.test.ts` |
| DB reflects failedAttempts=5 and lockedUntil set | `wrong-password.test.ts` "the 5th failure locks the account for 15 minutes (DB state)" |
| successful unlock resets failedAttempts and clears lockedUntil | `wrong-password.test.ts` "return to normal …" and "a success resets the counter …" |
| after lockout expiry, counter resets and a new wrong attempt starts from 1 | `wrong-password.test.ts` "after expiry a wrong proof counts from 1 again" (real clock moved with fake `Date`, no DB edit) |

Other consumers moved from `legacyUnlockCompatRegisterBody()` + `{ masterPassword, email }` to the pm-v1 body,
behaviour unchanged: `folders`, `tags`, `resources`, `security-be003`, `auth/fullflow` (real derivation),
`auth/lock`, `auth/refresh`, `auth/refresh-jwt-secret`, and `tests/integration/web/token-refresh`,
`auth-flow` (API tests), `rate-limit` (API tests).

**Skipped until FE-OPB-1 (t_2d3834a5):** 5 UI tests in `tests/integration/web` drive the web login/unlock forms,
which still POST the legacy `{ masterPassword, email }` body (the API now answers 400): `auth-flow` "AC-a" block
(3 tests) and `rate-limit` "UI shows rate-limit countdown …", "countdown decrements …". Each carries a comment
naming FE-OPB-1, which must re-enable them. Changing `apps/web` is outside the backend scope.

## Mutation check — `mutants.sh` → `mutants-output.txt`

18 mutants, 18 killed: lockout check skipped, unknown account short-circuits (no HMAC/compare), `Buffer.equals`
instead of `timingSafeEqual`, threshold 6, 10-minute lockout, expired lockout keeps the counter, success keeps the
counter, 401 body gains `message`, random HMAC key for known accounts, fixed zero salt / zero target for unknown
accounts, IV/tag swapped in the reply, attempts counted while locked, authProof logged, identifier not normalized,
authProof size not enforced, `masterPassword` accepted, lenient base64. M2 and M13 were re-run by hand to confirm
they fail on assertions, not on a syntax error. The script restores the sources and checks it with `cmp`.

## Other runs (this branch, local)

- `api-full-suite.txt`: `apps/services/api` full suite, 33 files, 813 tests passed, 44.7 s (master baseline measured
  on this host before the change: 31 files, 781 tests, 145 s — most suites no longer run Argon2id at all).
- `integration-web.txt`: root `tests/integration/web`, 13 passed, 5 skipped (see above).
- `typecheck.txt`: api `tsc --noEmit` and `pnpm -r typecheck`, exit 0.
- `scan-test-data.txt`: 14 findings, the same per-file FAIL list as `origin/master` (14; `security.test.ts` keeps its
  4 pre-existing findings at new line numbers). The new test files are clean.
- gitleaks on the branch range: see the PR body.

## Decisions recorded (not new crypto)

- 401 body is exactly `{ "error": "Invalid credentials" }` (A §3.2). The legacy body carried
  `{ error: "Unauthorized", message: "Invalid credentials" }`. The current web pages (`LoginPage.tsx`,
  `UnlockPage.tsx`) key on the status code and show their own text; they do not read this body.
- Steps 1–6 run in one synchronous better-sqlite3 transaction, so concurrent requests cannot interleave between
  reading and writing `failed_attempts` (tested with 12 parallel wrong proofs → exactly 5 counted).
- While locked, attempts are neither counted nor extend the lockout (A §6.2: return 401 "without comparing
  anything"). An expired lockout resets the counter before the attempt is evaluated (A §6.1).
- Malformed bodies (legacy `masterPassword`/`password`, unknown keys, identifier not a 1–320-char string, authProof
  not canonical padded base64 of 32 bytes) → ADR-004 400, independent of account existence, counter untouched.
