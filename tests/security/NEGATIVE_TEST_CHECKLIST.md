# NEGATIVE_TEST_CHECKLIST.md — Secure Password Manager

**Maintained by:** `qa` · **Consumed by:** `backend`, `frontend`, `browser`, `architect`, `docs`
**Status:** Revision 2 — signed by QA (t_615c6c79); Architect sign-off pending (§12)
**Task:** QA-001f (`t_11c01f92`), revision 2 `t_615c6c79` · **Test Types:** `meta`, `security` ·
**Last updated:** 2027-01-01 (checked against `master` `19cf036`)

---

## 1. Purpose and Scope

This is the **consolidated negative-test checklist artifact** required by `TEST_STRATEGY.md` §6.3. It enumerates every
mandatory negative-test case (per §6.2) together with the **owning test path** where the case lives, the **expected
safe failure**, the **SEC-001** vector / absolute rule it defends, and its **status** on `master`.

The five attack themes named in the QA-001f acceptance criteria are the primary organizing sections (§4.1–§4.5):

1. **Tampered ciphertext** — crypto integrity failures (SEC-001 V1/V7, Decision 5, AR-3; ADR-010).
2. **Auth abuse** — authentication / session / token abuse (SEC-001 V2/V5/V6; ADR-008 pm-v1).
3. **Leakage vectors** — secret exposure via logs/errors/URLs/telemetry/storage (SEC-001 V4, AR-2).
4. **Permission bypass** — authorization / ownership / level escalation (SEC-001 V2; ADR-003 §6).
5. **Origin spoofing** — bridge and extension-origin impersonation (SEC-001 V3, Decision 9; ADR-005 §3).

**Revision 2 (t_615c6c79).** Revision 1 (2026-09-17) was written before the code and before ADR-007, ADR-008 and
ADR-010. It named routes that do not exist (`/auth/login`, `/auth/logout`, `GET /users/{id}`, `/permissions`), a
server-side KDF and unlock, a `vaultKeyProof` field, and test files that were never created. Revision 2 keeps every
case ID (76) and, line by line:

- **keeps** the case when it still applies, with the real test file on `master`;
- **adapts** the case to the flow that replaced it (ADR-007 option B, ADR-008 pm-v1, ADR-010) and says what it was;
- marks it **N/A** with the reference that removed it (ADR section, or a later roadmap phase in `PROJECT_BRIEF.md` §6);
- marks it **planned** when the surface is not built yet (Firefox extension, backup), with the card that builds it.

The statuses come from the replay of this checklist in the pre-release security review `t_72879f5b`
(`tests/evidence/t_72879f5b/REPORT.md` §5), re-checked on `19cf036` (evidence: `tests/evidence/t_615c6c79/`).

**Out of scope:** CI *wiring* (QA-001b), Playwright matrix (QA-001c), SAST/dependency/secret-scan *config* (QA-001d),
fixture/coverage *implementation* (QA-001e), artifact *upload* (QA-001g), sign-off *enforcement* (QA-001h).

---

## 2. How to Read a Case

Every case below is a row with six fields:

| Field | Meaning |
|---|---|
| **ID** | Stable identifier (`<THEME>-<nn>`), referenced by tests and review notes. Never renumbered. |
| **Negative case** | The exact failure mode or abuse input being exercised. |
| **Expected safe failure** | How the system must fail: correct code/status, generic message, no secret material, no state mutation. |
| **Owning test path** | Test file(s) on `master` that exercise the case, with the test title in parentheses. For `planned` rows: the target location. |
| **Vector / rule** | The SEC-001 vector (`V1`–`V7`) and/or absolute rule (`AR-1`–`AR-6`) the case defends. |
| **Status** | One of the values in §2.2. |

### 2.1 What every negative test must assert (TEST_STRATEGY §6.1)

A case is **not** satisfied by "it threw". Each implemented test must assert **all five**:

1. **Correct failure semantics** — the exact error code / HTTP status from ADR-004 / ADR-008 (or the documented error
   shape).
2. **Generic message** — no cryptographic detail, no stack trace, no existence oracle.
3. **No secret leakage** — response/log must not contain `password`, `secret`, `token`, `key`, `vaultKey`, `authProof`,
   `iv`, `tag`, `ciphertext`, `plaintext`, or any hex/base64 blob that could be secret material.
4. **No side effects** — a failed operation must not mutate DB state, session state, or in-memory key material
   (asserted by before/after snapshots).
5. **Vector reference** — the test names the SEC-001 vector it defends (or `n/a — general robustness`).

### 2.2 Status values

| Status | Meaning | Required in the row |
|---|---|---|
| `covered` | A test on `master` exercises the case and passed in the replay. | Every cited path exists. |
| `partial` | Part of the case is covered; the rest is a known gap. | Existing paths; the card tracking the gap. |
| `gap` | No test, or the behaviour is wrong. | The card tracking it. |
| `planned` | The surface is not built yet; the test must land with the card that builds it (TEST_STRATEGY §6.3). | The building card. |
| `N/A` | The case does not apply: replaced by a later decision, or outside V1. | The ADR section / roadmap phase that removed it. |

`scripts/qa/validate-checklist.mjs` enforces this table (§8).

---

## 3. Reference Surfaces (what each theme attacks)

| Theme | Primary surface on `master` | Key source of truth |
|---|---|---|
| Tampered ciphertext | `packages/crypto/` (AES-256-GCM, HKDF, vault-key wrap, resource secret) + `apps/web/src/auth/` (client derivation) + `POST /api/v1/resources` IV check | SEC-001 Decisions 1–5; AR-1, AR-3; ADR-007 option B; ADR-010 |
| Auth abuse | `POST /auth/register`, `/auth/prelogin`, `/auth/unlock`, `/auth/refresh`, `/auth/lock`, `/auth/change-password`, `GET /auth/status` + JWT middleware | ADR-008 Parts A/B/C; SEC-001 Decision 6 |
| Leakage vectors | Fastify logger (production JSON, redaction), error handler, client storage, CSP, CI secret scans | SEC-001 V4; AR-2; ADR-004 envelope |
| Permission bypass | `/api/v1/resources`, `/api/v1/folders`, `/api/v1/tags` + centralized authorization (group grants read at request time) | ADR-003 §6; ADR-004; SEC-001 V2 |
| Origin spoofing | Extension bridge `postMessage` + content script + manifest (extension not built beyond `apps/browser-firefox/manifest.json`); web-app CSP | ADR-005 §3–§6; SEC-001 Decision 9; ADR-002 §6 |

There is no `/auth/login` (unlock is the two-step `prelogin` + `unlock` of ADR-008 A §3), no `/auth/logout` (the
session ends with `/auth/lock`), no `GET /users/{id}` and no `/permissions` route (sharing is roadmap phase 4,
`PROJECT_BRIEF.md` §6). The server runs no KDF and never holds the plaintext vault key (ADR-008 C §8, ADR-007 option B).

---

## 4. Primary Categories (acceptance criteria)

### 4.1 Tampered Ciphertext (crypto integrity — §6.2-A)

Every case asserts: decryption **fails**, returns the generic error (no crypto detail), leaks **no** plaintext, and
mutates **no** state. Owning suites: `packages/crypto/tests/` (primitives, resource secret, client derivation),
`apps/services/api/tests/` (server-side IV check), `tests/e2e/web/security-tamper.spec.ts` (end to end).

| ID | Negative case | Expected safe failure | Owning test path | Vector / rule | Status |
|---|---|---|---|---|---|
| CRY-01 | Tampered ciphertext — byte flip in a resource secret or in `vaultKeyEncrypted` | GCM tag fails → generic error; no plaintext returned | `packages/crypto/tests/resource-secret.test.ts` (an altered ciphertext or IV is refused) · `packages/crypto/tests/client-derivation.test.ts` (an altered ciphertext is rejected, every byte position) · `packages/crypto/tests/crypto.test.ts` · `tests/e2e/web/security-tamper.spec.ts` | V1 · AR-3 · Decision 5 | covered |
| CRY-02 | Corrupted / truncated authentication tag (`secretTag`, `vaultKeyTag`) | Tag verification fails → decrypt rejected | `packages/crypto/tests/resource-secret.test.ts` (an altered tag is refused, every byte position) · `packages/crypto/tests/client-derivation.test.ts` (altered tag; truncated tag) | V1 · AR-3 · Decision 5 | covered |
| CRY-03 | Wrong nonce — substituted IV, or a `secretIv` already used in the vault | Substituted IV → decrypt fails. Reused IV → `409` naming `/secretIv`, nothing inserted, security event logged at `warn` in production with no secret material | `packages/crypto/tests/client-derivation.test.ts` (an altered IV or a wrong key is rejected) · `apps/services/api/tests/resources-client-id.test.ts` (POST reusing an IV already stored → 409) · `apps/services/api/tests/production-logging.test.ts` (IV reuse → warn JSON event on stdout) | V1 · AR-3 · Decision 4 | covered |
| CRY-04 | Truncated ciphertext / malformed blob | Decrypt fails generically; no partial plaintext | `packages/crypto/tests/client-derivation.test.ts` (wrong sizes are rejected) · `packages/crypto/tests/resource-secret.test.ts` (malformed blob → identical errors) | V1 · AR-3 | covered |
| CRY-05 | Wrong AAD / resource binding — ciphertext copied from resource A to resource B | AAD mismatch → decrypt fails; swap rejected | `packages/crypto/tests/resource-secret.test.ts` (a ciphertext copied to another resource id is refused; refuses a blob sealed without AAD) | V1 · AR-3 · Decision 5 · ADR-010 | covered |
| CRY-06 | Wrong key — decrypting with another vault key | Decrypt fails; same error as bad data (no oracle) | `packages/crypto/tests/resource-secret.test.ts` (a different vault key is refused; identical errors) · `packages/crypto/tests/client-derivation.test.ts` (wrong key) | V1 · AR-3 · Decision 3 | covered |
| CRY-07 | Wrong format version — payload `v` other than 1 (ADR-010) | Same generic error; no decrypt with another construction; encrypt refuses `v ≠ 1` | `packages/crypto/tests/resource-secret.test.ts` (v ≠ 1 → identical errors; encrypt refuses a payload without v = 1) | V7 · AR-3 · Decision 8 · ADR-010 | covered |
| CRY-08 | *Adapted (ADR-007 B, ADR-008 A §1, C §8).* Wrong master password: the client derives another `authProof` and cannot unwrap the vault key; the server sees only the proof. Was: server-side KDF and unwrap | Local unwrap fails; `/auth/unlock` returns the single `401 Invalid credentials`; no vault key materialized | `packages/crypto/tests/client-derivation.test.ts` (another password gives another authProof, and its vaultKey cannot unwrap) · `apps/services/api/tests/auth/unlock.test.ts` · `apps/services/api/tests/auth/wrong-password.test.ts` | V2 · AR-3 · Decision 3/6 | covered |
| CRY-09 | KDF parameter tampering — prelogin returns lowered memory/iterations, or registration sends out-of-policy `kdfParams` | Client refuses parameters other than `KDF_PARAMS` before deriving or sending anything; server rejects them at registration | `apps/web/src/auth/pmV1.test.ts` (rejects prelogin parameters other than KDF_PARAMS) · `apps/web/src/auth/changePassword.test.ts` (refuses unexpected KDF parameters) · `apps/services/api/tests/auth/register-body.unit.test.ts` (kdfParamsError: deep-equal KDF_PARAMS, strict comparison, extra or missing key) | V1 · AR-3 · Decision 1 · ADR-008 A §1.1 | covered |
| CRY-10 | Nonce reuse detection — same IV presented twice for the same vault | Security event logged at `warn` (production JSON, no secret); the write fails closed | `apps/services/api/tests/resources-client-id.test.ts` · `apps/services/api/tests/production-logging.test.ts` (second POST with the same secretIv → 409, one warn JSON event) | V1 · Decision 4 | covered |

**Corrupted backup / migration integrity (AR-5, SEC-001 V7)** — these are tampered-ciphertext variants at the
archive/schema level, enumerated in §5.3 below.

### 4.2 Auth Abuse (authentication / session / token — §6.2-B auth subset)

Primary surface: `POST /auth/register`, `/auth/prelogin`, `/auth/unlock`, `/auth/refresh`, `/auth/lock`,
`/auth/change-password`, `GET /auth/status` + JWT middleware (ADR-008; SEC-001 Decision 6). Owning suites:
`apps/services/api/tests/auth/`, the entity suites in `apps/services/api/tests/`, and `tests/e2e/web/` for the
user-visible flows.

| ID | Negative case | Expected safe failure | Owning test path | Vector / rule | Status |
|---|---|---|---|---|---|
| AUTH-01 | Unlock with a wrong master password (wrong `authProof`) | `401` with the single body `{"error":"Invalid credentials"}`; identical for unknown account and lockout | `apps/services/api/tests/auth/wrong-password.test.ts` (locked, wrong proof and unknown account answer identically) · `tests/e2e/web/rate-limit.spec.ts` | V2 · AR-3 · ADR-008 A §3.2 | covered |
| AUTH-02 | Unknown identifier — account enumeration | Prelogin returns stable fake parameters (same shape, byte-identical on repeat); unlock runs the same HMAC + `timingSafeEqual`; same 401 | `apps/services/api/tests/auth/prelogin.test.ts` (unknown account; known and unknown replies have the same shape) · `apps/services/api/tests/auth/unlock-security.test.ts` (unknown account: one HMAC-SHA256, one timingSafeEqual) | V2 · V4 · ADR-008 A §3.1.1 | partial — registration still answers `409` on an existing account: t_527182b2 |
| AUTH-03 | *Adapted (ADR-008 A §3.2).* Unlock with a missing / malformed `authProof` (wrong type, not base64, wrong size, extra field). Was: `vaultKeyProof` on `/auth/login` | `400` validation error; value never echoed; no proof left on `request.body`; no session issued | `apps/services/api/tests/auth/unlock-body.unit.test.ts` · `apps/services/api/tests/auth/proof-strip-on-error.test.ts` (→ 400, no proof left on request.body) | V2 · AR-2 | covered |
| AUTH-04 | MFA failure — wrong / expired / reused TOTP code | Not applicable in V1: no MFA on the account | — | V2 · V5 | N/A — no MFA in V1; TOTP is roadmap phase 4 (`PROJECT_BRIEF.md` §6), extension TOTP is the BR-003d stretch t_bd7a460a |
| AUTH-05 | Missing `Authorization` header on a protected endpoint | `401` (not 403); no resource info leaked | `apps/services/api/tests/resources.test.ts` · `apps/services/api/tests/folders.test.ts` · `apps/services/api/tests/tags.test.ts` (returns 401 with no Authorization header) · `apps/services/api/tests/auth/lock.test.ts` | V2 | covered |
| AUTH-06 | Expired JWT access token | `401`; refresh path required | `apps/services/api/tests/auth/jwt.test.ts` (expired token throws) · `apps/services/api/tests/auth/security.test.ts` (rejects expired token even with valid signature) | V2 · V5 · Decision 6 | covered |
| AUTH-07 | Malformed / tampered JWT (bad signature, altered claims) | `401`; signature verification fails | `apps/services/api/tests/auth/jwt.test.ts` (tampered payload; tampered signature) · `apps/services/api/tests/auth/security.test.ts` | V2 | covered |
| AUTH-08 | Revoked access token reused — after `/auth/lock` or after a password change | `401` even within the nominal expiry window | `apps/services/api/tests/auth/security.test.ts` (access token rejected after /auth/lock) · `apps/services/api/tests/auth/token-gen.test.ts` (every pre-change token is refused) | V2 · V5 · ADR-008 B §5 | covered |
| AUTH-09 | JWT algorithm confusion (`alg=none`, HS512 instead of HS256) | `401`; the verifier accepts HS256 only. `aud`/`iss` are not issued: one API is both issuer and audience, so no claim to confuse (review t_72879f5b §5.2) | `apps/services/api/tests/auth/security.test.ts` (rejects alg=none; rejects alg=HS512) | V2 · AR-1 | covered |
| AUTH-10 | Refresh token reuse after rotation (token replay) | `401`; the replay revokes the whole session (token family) | `apps/services/api/tests/auth/refresh-reuse.test.ts` (replay revokes the session and its access tokens; 401 byte-identical to an unknown token; `refresh_token_reuse` event without secrets; other sessions untouched; records purged at session end) · `apps/services/api/tests/auth/security.test.ts` | V2 · V5 · Decision 6 | covered |
| AUTH-11 | Refresh with an invalid / expired / revoked refresh token | `401`; no new access token; no cross-user session | `apps/services/api/tests/auth/refresh.test.ts` (invalid refresh token; after lock) · `apps/services/api/tests/auth/token-gen.test.ts` | V2 · V5 | covered |
| AUTH-12 | *Adapted — no `/auth/logout` in V1; the session ends with `POST /auth/lock`.* Lock twice, or use the session after lock | Second lock idempotent (`200`); access token → `401`; refresh → `401` | `apps/services/api/tests/auth/lock.test.ts` (POST /auth/lock again is idempotent) · `apps/services/api/tests/auth/refresh.test.ts` (after lock, POST /auth/refresh returns 401) | V5 · Decision 6 | covered |
| AUTH-13 | *Adapted (ADR-007 B).* Lock (`POST /auth/lock`) then use the session. Was: "vault key cleared from server memory" — the server never holds it | Session revoked server-side (`401` afterwards, re-unlock required); the web client drops the vault key from memory | `apps/services/api/tests/auth/lock.test.ts` (after lock, GET /auth/status returns 401) · `apps/web/src/auth/MasterPasswordForm.test.tsx` (clears the vault key on lock) | V5 · Decision 6 | covered |
| AUTH-14 | Auto-lock after 15 min of inactivity not enforced | Refresh and status answer `401` "inactivity"; the web app returns to unlock | `apps/services/api/tests/auth/refresh.test.ts` (401 inactivity when lastUsedAt exceeds timeout) · `tests/e2e/web/session-expiry.spec.ts` | V5 · Decision 6 | covered |
| AUTH-15 | Master password never reaches the server — a body carrying `masterPassword` or any password-named field | `400` naming the field, at register, unlock and change-password | `apps/services/api/tests/auth/unlock-body.unit.test.ts` · `apps/services/api/tests/auth/register-body.unit.test.ts` (reports password fields before any other unknown field) · `apps/services/api/tests/auth/change-password-body.unit.test.ts` | V2 · AR-2 · Decision 3 | covered |
| AUTH-16 | Brute force — rapid repeated prelogin / unlock / register | Prelogin: `429` after 20/min per IP without touching the lockout counter; unlock: lockout after 5 failures, not observable | `apps/services/api/tests/auth/prelogin.test.ts` (21st → 429) · `apps/services/api/tests/auth/wrong-password.test.ts` (concurrent wrong attempts cannot slip past the threshold) | V2 · ADR-008 A §6 | partial — `/auth/register` has no limit: t_527182b2 |

### 4.3 Leakage Vectors (secret exposure — §3.3.2, AR-2)

Every case asserts the **absence** of secret material, not a specific HTTP code. Owning suites: the `*-security`
suites in `apps/services/api/tests/auth/`, `apps/services/api/tests/production-logging.test.ts`,
`apps/services/api/tests/error-handler.test.ts`, the crypto suites, and the CI scans.

| ID | Negative case | Expected safe failure | Owning test path | Vector / rule | Status |
|---|---|---|---|---|---|
| LEAK-01 | Logger serializing a request/response containing a secret-named field | Whole log capture holds no proof, token or key in any encoding; redaction paths censor headers and bodies | `apps/services/api/tests/auth/unlock-security.test.ts` (authProof never reaches the logs) · `apps/services/api/tests/auth/change-password-security.test.ts` · `apps/services/api/tests/production-logging.test.ts` (redaction paths hold) | V4 · AR-2 | covered |
| LEAK-02 | 500 error leaking a stack trace in production | Stack trace stripped; generic envelope error; production log line has no stack and no body | `apps/services/api/tests/error-handler.test.ts` (never leaks a stack trace in a 500 response) · `apps/services/api/tests/production-logging.test.ts` (5xx → one error-level JSON line) | V4 · AR-2 | covered |
| LEAK-03 | Crypto error leaking detail (bad tag, IV, wrong id, version) | One identical error for every cause; no `tag`, `iv`, ciphertext, algorithm or library detail | `packages/crypto/tests/resource-secret.test.ts` (identical errors) · `packages/crypto/tests/client-derivation.test.ts` | V4 · AR-3 · Decision 5 | covered |
| LEAK-04 | Secret/token in a URL query string or path segment | Auth and secret values only in POST bodies / `Authorization` header | None yet. True by construction (every `/auth/*` route is POST, `GET /auth/status` reads the header); target: `apps/services/api/tests/` (route inventory) and `tests/integration/web/` (fetch URL scan) | V4 · AR-2 | partial — no dedicated test: t_8e0e5a3b |
| LEAK-05 | `salt`, `kdfParams`, `vaultKeyEncrypted` returned by `GET /users/{id}` | Replaced: prelogin returns `salt`, `kdfParams`, `verifierSecret` to any caller (stable fakes for unknown accounts) and unlock returns the wrapped vault key after the proof, by design | — | V4 · AR-2 | N/A — replaced by ADR-008 A §3.1/§3.2 (and §5 leak statement); no `GET /users/{id}` route |
| LEAK-06 | Decrypted plaintext in any API response or error body | Server holds no plaintext; a plaintext sent at create time never comes back, errors never echo it | `apps/services/api/tests/security-be003.test.ts` (plaintext supplied at create time never appears in any response body; error never echoes the attempted plaintext) | V4 · AR-2 · Decision 3 | covered |
| LEAK-07 | Plaintext secret or vault key persisted to `localStorage`/`sessionStorage`/`IndexedDB` (web) or `storage.local` (extension) | Nothing secret in persistent storage | `tests/e2e/web/security-tamper.spec.ts` (no ciphertext, key or plaintext is persisted in Web Storage or IndexedDB) · `apps/web/src/components/ResourceDetailModal.test.tsx` (writes nothing to localStorage; never opens IndexedDB) | V5 · AR-2 · BR-002e | partial — web covered; extension half planned: t_b1a8b77e |
| LEAK-08 | Telemetry / analytics / beacon endpoint in the bundle | No telemetry SDK or beacon call exists | `apps/web/csp.test.ts` (`connect-src 'self'` limits where the page can send); no scan of the built bundle | V4 · SEC-001 V4 control | partial — no bundle/import scan: t_8e0e5a3b |
| LEAK-09 | `console.*` in production crypto/auth code paths | ESLint `no-console` fails the lint | None: no ESLint config in `apps/services/api/`, `packages/crypto/`, `packages/shared/`; `apps/web/eslint.config.mjs` has no `no-console` | V4 · AR-2 | gap — t_1dd4225c |
| LEAK-10 | Real secret committed to repo / history | `gitleaks` + `truffleHog` detect → build fails; rotation required (AR-2) | `pnpm scan:secrets` · `.github/workflows/ci.yml` (secret scans per PR and weekly full history, baseline format guard) | V1/V4 · AR-2 | covered |
| LEAK-11 | AAD/metadata bindings echo secret material in errors | The error carries no plaintext and no secret | `packages/crypto/tests/resource-secret.test.ts` (the error carries no plaintext) | V4 · Decision 5 | covered |

### 4.4 Permission Bypass (authorization / ownership — §6.2-B authz subset)

Primary surface: centralized authorization + every entity endpoint under `/api/v1` (ADR-003 §6.2; ADR-004). V1 reads
group and direct grants at request time; creating or revoking grants (sharing) is roadmap phase 4. Owning suites:
`apps/services/api/tests/permissions.test.ts`, `resources.test.ts`, `folders.test.ts`, `security-be003.test.ts`.

| ID | Negative case | Expected safe failure | Owning test path | Vector / rule | Status |
|---|---|---|---|---|---|
| PERM-01 | IDOR — user B requests user A's resource/folder/tag by UUID | `404`, byte-identical to a nonexistent id (no existence oracle); never returns the entity | `apps/services/api/tests/resources.test.ts` (returns 404 for another user's resource) · `apps/services/api/tests/folders.test.ts` (404, not 403) · `apps/services/api/tests/security-be003.test.ts` (byte-identical 404 envelopes) | V2 · ADR-003 §6.2 | covered |
| PERM-02 | `read`-only grantee attempts `PATCH`/`DELETE` | `403`; state unchanged | `apps/services/api/tests/folders.test.ts` (a read grant is not enough to PATCH; group read grant) · `apps/services/api/tests/permissions.test.ts` (403 below the required level) | V2 · ADR-003 §3.5 | covered |
| PERM-03 | `update`-only grantee attempts to grant/revoke permissions | No grant/revoke endpoint exists in V1 | — | V2 · ADR-003 §3.5 | N/A — no `/permissions` route; sharing is roadmap phase 4 (`PROJECT_BRIEF.md` §6) |
| PERM-04 | Non-owner grants themselves Owner via `POST /permissions` | No grant endpoint exists in V1 | — | V2 · ADR-003 §6.2 step 7 | N/A — no `/permissions` route; sharing is roadmap phase 4 (`PROJECT_BRIEF.md` §6) |
| PERM-05 | Revoke a permission the caller did not grant and does not own | No revoke endpoint exists in V1 | — | V2 · ADR-003 §6.2 | N/A — no `/permissions` route; sharing is roadmap phase 4 (`PROJECT_BRIEF.md` §6) |
| PERM-06 | List soft-deleted resources of another vault (`include_deleted=true`) | `include_deleted` is limited to the caller's own vault | `apps/services/api/tests/resources.test.ts` (excludes soft-deleted resources by default, includes with include_deleted=true) | V2 · ADR-004 | covered |
| PERM-07 | Folder `permissionMask` propagation on a resource the user does **not** own | Mask applied only "where possible" (acting user is Owner); no permission granted otherwise | `apps/services/api/tests/permissions.test.ts` (copies the mask onto the resource when the acting user is Owner) | V2 · ADR-003 §3.4/§6.3 | covered |
| PERM-08 | Cross-folder move with conflicting masks / existing explicit permissions | No resolution rule decided; nothing to test until sharing exists | — | V2 · ADR-003 §10 Q2 | N/A — ADR-003 §10 open question 2; sharing is roadmap phase 4 (`PROJECT_BRIEF.md` §6) |
| PERM-09 | Cross-vault access — folder/tag/resource of vault A used through vault B | `400`/`403`; entities are vault-scoped | `apps/services/api/tests/folders.test.ts` (parentId in a different vault → 400; vaultId mismatch → 403) · `apps/services/api/tests/resources.test.ts` (vaultId mismatch → 403) | V2 · ADR-003 §3.6 | covered |
| PERM-10 | List endpoints leak another user's metadata | Lists filtered to the requester's own vault | `apps/services/api/tests/folders.test.ts` (a shared folder does NOT appear in the grantee's own LIST) | V2 · SEC-001 V2 control | covered |
| PERM-11 | *Adapted (group grants are read-only in V1).* A group grant reaches a non-member, or the level is not resolved at request time | Non-members get nothing from a group grant; the highest level across memberships wins. Membership removal is phase 4 | `apps/services/api/tests/permissions.test.ts` (non-members of the granted group get no access; highest level across memberships wins) · `apps/services/api/tests/folders.test.ts` (group member can GET a folder shared with their group) | V2 · ADR-003 §6.2 step 5 | covered |
| PERM-12 | Sole-owner group deletion lock-out | No group deletion in V1 | — | V2 · ADR-003 §3.7 | N/A — group management is roadmap phase 4 (`PROJECT_BRIEF.md` §6) |

### 4.5 Origin Spoofing (bridge / extension — §6.2-C and §6.2-D)

Primary surface: extension background worker + content script + web-app bridge handler (ADR-005 §3–§6; SEC-001
Decision 9). The Firefox extension is roadmap phase 2: on `master` only `apps/browser-firefox/manifest.json` and
`package.json` exist, so the bridge cases are `planned` and their tests land with the building cards (BR-001…BR-003).
Target suites: `apps/browser-firefox/src/background/`, `apps/browser-firefox/src/content/`, `packages/shared/`,
`tests/e2e/extension/`.

| ID | Negative case | Expected safe failure | Owning test path | Vector / rule | Status |
|---|---|---|---|---|---|
| ORG-01 | Bridge message from a wrong web origin (attacker page) to the background worker | Dropped silently; `sender.origin !== WEB_APP_ORIGIN` → no handler; rejected origin **not** logged | target `apps/browser-firefox/src/background/` | V3 · Decision 9 · ADR-005 §3.1 | planned — BR-001f t_4f42e589 |
| ORG-02 | Web app receives a response from a non-`moz-extension://` source | Ignored; response dropped | target `apps/web/src/` (bridge handler) | V3 · ADR-005 §3.2 | planned — BR-002d t_acd800fe |
| ORG-03 | Spoofed extension ID / wrong `moz-extension://` target for `postMessage` | Web app sends only to the configured extension ID; no wildcard broadcast | target `apps/web/src/` (bridge handler) | V3 · ADR-005 §3.2 | planned — BR-002d t_acd800fe |
| ORG-04 | Content script (third-party page origin) sends a message to the background worker | Rejected — content-script origin is the page origin, not the web app | target `apps/browser-firefox/src/background/` | V3 · ADR-005 §3.4 | planned — BR-001f t_4f42e589 |
| ORG-05 | Unknown `type` in the bridge envelope | Dropped silently; unknown type not logged | target `packages/shared/` (envelope guards) | V3 · ADR-005 §2.3 | planned — BR-001e t_e5142129 |
| ORG-06 | Malformed envelope / missing field / wrong types | Dropped (typed guard rejects); no crash, no leak | target `packages/shared/` (envelope guards) | V3 · ADR-005 §2.1 | planned — BR-001e t_e5142129 |
| ORG-07 | Extra/unexpected field in the payload | Rejected or ignored by the strict guard; not forwarded | target `packages/shared/` (envelope guards) | V3 | planned — BR-001e t_e5142129 |
| ORG-08 | Oversized bridge payload | Dropped before processing (size cap) | target `apps/browser-firefox/src/background/` | V3 | planned — BR-002d t_acd800fe |
| ORG-09 | Replayed message (duplicate `LOCK_STATE_CHANGED` / stale `ts`) | Idempotent; stale lock state does not desync or unlock | target `apps/browser-firefox/src/background/` | V3 · Decision 9 | planned — BR-002a t_83dc1b35 |
| ORG-10 | Secret-bearing bridge payload (master password / vault key / ciphertext) | Never occurs; static scan of message construction + runtime assertion reject it | target `apps/web/src/` and `apps/browser-firefox/src/background/` | V3 · AR-2 · ADR-005 §6 | planned — BR-002c t_974b5e77 |
| ORG-11 | Content-script message carrying the full secret object (notes/custom fields) | Content script receives only `{username, password}` | target `apps/browser-firefox/src/content/` | V3 · ADR-005 §5.3 | planned — BR-003b t_c5d9ea01 |
| ORG-12 | Autofill without explicit user action / on page load / on a non-login form | No fill; fill requires icon click + credential selection | target `apps/browser-firefox/src/content/` · `tests/e2e/extension/` | V3 · ADR-005 §5.3 | planned — BR-003b t_c5d9ea01, BR-003e t_8e4c8bfa |
| ORG-13 | Vault key in `storage.local` or reaching a content script | Never persisted; content script never sees it | target `apps/browser-firefox/src/background/` | V3/V5 · BR-002e | planned — BR-002e t_b1a8b77e |
| ORG-14 | Extension manifest gains `<all_urls>` or an extra permission without an ADR update | Permission diff test fails when the manifest diverges from ADR-005 §4.1 | `apps/browser-firefox/manifest.json` (conforms today; no diff test) | V3 · ADR-005 §4.1 | partial — manifest diff test / `web-ext lint`: BR-001g t_2154551e |
| ORG-15 | CSP violation — inline script / eval in the web app or the extension | Blocked by the policy that is served. Web app: the SEC-001 Vector 3 policy (header from `vite preview` and the reverse proxy; `'wasm-unsafe-eval'` for the Argon2id WASM only), so inline scripts, inline handlers, `eval` and `new Function` stay blocked and the violation is reported. Extension: `script-src 'self'; object-src 'none'` (BR-001a) | `tests/e2e/web/security-csp.spec.ts` · `apps/web/csp.test.ts` | V3 · SEC-001 V3 control | partial — web covered; extension manifest CSP untested: BR-001g t_2154551e |

---

## 5. Supplementary Categories (TEST_STRATEGY §6.2 D/E/F completeness)

These complete the §6.2 enumeration. Items already fully covered by a §4 row are not repeated; only the residual cases
are listed here.

### 5.1 Web UI abuse (§6.2-E)

| ID | Negative case | Expected safe failure | Owning test path | Vector / rule | Status |
|---|---|---|---|---|---|
| WEB-01 | XSS payload in every free-text field (name, username, uri, description, tag, folder) | Rendered inert; no script execution | `tests/e2e/web/security-xss.spec.ts` | V3 · V4 | covered |
| WEB-02 | Deep link to a protected route while locked | Redirected to unlock/login; no content flash | `apps/web/src/auth/RequireAuth.test.tsx` (redirects to /login when no session is active) · `apps/web/src/App.integration.test.tsx` (session guard) | V5 | covered |
| WEB-03 | Action submitted while the API is down / times out | No partial state written; error surfaced; no plaintext left in state | `apps/web/src/api/optimisticEdit.test.ts` · `apps/web/src/pages/VaultPage.optimistic.test.tsx` | V5 · general | covered |
| WEB-04 | Lock during an in-flight request | No plaintext left in React state after lock; late response discarded | `apps/web/src/components/ResourceDetailModal.test.tsx` (discards a decryption that completes after the session locked) · `apps/web/src/components/ResourceForm.test.tsx` (drops the typed password when the session locks) | V5 · Decision 6 | covered |
| WEB-05 | Back/forward navigation after lock | The guarded history entry is replaced; no stale plaintext rendered | `apps/web/src/auth/RequireAuth.test.tsx` (replaces the guarded history entry so Back does not re-enter it) | V5 | covered |

### 5.2 Extension runtime (§6.2-D) — residuals not already in §4.5

| ID | Negative case | Expected safe failure | Owning test path | Vector / rule | Status |
|---|---|---|---|---|---|
| EXT-01 | No fill on pages without a detectable login form (signup, search) | Content script does not fill; separate user action required | target `apps/browser-firefox/src/content/` | V3 · ADR-005 §5.3 | planned — BR-003a t_4b263ba0 |
| EXT-02 | Extension fetches from a non-API domain (no `<all_urls>`) | Blocked by manifest permissions | target `tests/e2e/extension/` | V3 · ADR-005 §4.1 | planned — BR-003e t_8e4c8bfa |

### 5.3 Migration / Backup corruption (§6.2-F, AR-5)

| ID | Negative case | Expected safe failure | Owning test path | Vector / rule | Status |
|---|---|---|---|---|---|
| MIG-01 | Migration fails partway | Rolled back atomically; prior data readable; re-runnable | `apps/services/api/tests/migration-be-opb2.test.ts` (aborts and rolls back atomically) | V7 · AR-5 | covered |
| MIG-02 | Down-script restores the previous schema/format | SEC-001 AR-5 still requires it; no down script exists. Decision t_b92bb423: forward-only migrations, rollback = ADR-015 pre-migration snapshot | None: `apps/services/api/src/migrate.ts` only applies `apps/services/api/migrations/*.sql` forward | V7 · AR-5 | gap — AR-5 amendment t_80e31cae; snapshot before migration t_41f1c1ec |
| MIG-03 | Corrupted backup archive | Integrity check fails closed; restore refused | target `tests/e2e/` or `apps/services/api/tests/` with the backup tooling | V7 · Decision 8 | planned — ADR-015 t_1ef5e5c8, implementation t_41f1c1ec, QA t_148caf70 |
| MIG-04 | Backup version-tag mismatch / newer database than the code | Clear, non-destructive refusal; no restore of an incompatible format | target `apps/services/api/tests/` with the backup tooling | V7 · Decision 8 | planned — ADR-015 t_1ef5e5c8, implementation t_41f1c1ec, QA t_148caf70 |
| MIG-05 | In-place destructive re-encryption (KDF/param change) | Old ciphertext retained until the new one is verified | `apps/services/api/tests/auth/change-password.test.ts` (B §4: replaces the verifier and the wrapped vault key in one update; two concurrent changes, exactly one succeeds); no re-encryption migration exists yet | V7 · AR-5 · Decision 3 | partial — writes are atomic but not verified before overwrite: t_41f1c1ec |

---

## 6. Traceability Matrix

### 6.1 Acceptance-criteria coverage

| Required theme | §4 section | Case IDs | Count |
|---|---|---|---|
| Tampered ciphertext | §4.1 | CRY-01 … CRY-10 | 10 |
| Auth abuse | §4.2 | AUTH-01 … AUTH-16 | 16 |
| Leakage vectors | §4.3 | LEAK-01 … LEAK-11 | 11 |
| Permission bypass | §4.4 | PERM-01 … PERM-12 | 12 |
| Origin spoofing | §4.5 | ORG-01 … ORG-15 | 15 |

### 6.2 TEST_STRATEGY §6.2 category coverage

| §6.2 category | Where enumerated | Case IDs |
|---|---|---|
| A. Crypto (AR-3) | §4.1 | CRY-01 … CRY-10 |
| B. API | §4.2 (auth) + §4.4 (authz) + §4.3 (leakage/URLs) | AUTH-*, PERM-*, LEAK-04/05/06 |
| C. Bridge | §4.5 | ORG-01 … ORG-11 |
| D. Extension runtime | §4.5 (ORG-12…15) + §5.2 | ORG-12…15, EXT-01/02 |
| E. Web UI | §5.1 | WEB-01 … WEB-05 |
| F. Migration/backup | §5.3 | MIG-01 … MIG-05 |

### 6.3 SEC-001 vector coverage

Every vector V1–V7 is defended by at least one case above (V1: CRY-*, LEAK-10; V2: AUTH-*, PERM-*; V3: ORG-*, WEB-01,
EXT-*; V4: LEAK-*; V5: AUTH-06/08/13/14, LEAK-07, ORG-13, WEB-02/03/04/05; V6: see below; V7: MIG-*, CRY-07).
Vector V6 (forgotten master password) is a *recovery* concern, not a tamper/auth bypass. V1 ships without a recovery kit
(ADR-008 C §4; decision t_3238d0f3, SEC-001 V6 amendment t_80e31cae); its negative case (no reset without recovery
material) is therefore by construction, and the registration warning is tracked by t_3d558494.

### 6.4 Status on `master` `19cf036`

Computed by `scripts/qa/validate-checklist.mjs` from the Status column (transcript in `tests/evidence/t_615c6c79/`):

| Status | Count | Case IDs |
|---|---|---|
| covered | 41 | CRY-01…10; AUTH-01, 03, 05, 06, 07, 08, 09, 11, 12, 13, 14, 15; LEAK-01, 02, 03, 06, 10, 11; PERM-01, 02, 06, 07, 09, 10, 11; WEB-01…05; MIG-01 |
| partial | 8 | AUTH-02, AUTH-16, LEAK-04, LEAK-07, LEAK-08, ORG-14, ORG-15, MIG-05 |
| gap | 3 | AUTH-10, LEAK-09, MIG-02 |
| planned | 17 | ORG-01…13, EXT-01, EXT-02, MIG-03, MIG-04 |
| N/A | 7 | AUTH-04, LEAK-05, PERM-03, PERM-04, PERM-05, PERM-08, PERM-12 |

Difference from the replay in `tests/evidence/t_72879f5b/REPORT.md` §5 (40 PASS, 9 PARTIAL, 3 FAIL, 24 N/A on
`6765249`): CRY-03 and CRY-10 are `covered` since the production-logging fix t_3dde3705
(`apps/services/api/tests/production-logging.test.ts`); AUTH-09 is `covered` once adapted (no `aud`/`iss` claim is
issued); LEAK-07 and ORG-15 are `partial` because their extension half is not built or not tested; the 24 N/A split into
7 `N/A` (case removed) and 17 `planned` (surface not built yet).

Since `t_b2f8021e` (ADR-008 C §13, refresh token reuse detection): AUTH-10 is `covered`, so the tally on that branch
is 42 covered and 2 gap (LEAK-09, MIG-02); the table above stays the snapshot of `19cf036`.

---

## 7. Delivery and Verification Rules

1. **This artifact is `meta, security`.** The evidence for a revision is (a) this checklist, and (b) the mechanical
   self-validation in §8.
2. **Negative tests are part of the PR that introduces the behavior** (TEST_STRATEGY §6.3) — never deferred. Each
   implementing card is reviewed against this checklist: for every endpoint/message type, the count of negative cases
   must be ≥ the count of documented failure modes (§6.2). A card that builds a `planned` surface updates the row to
   `covered` with the real test path in the same PR.
3. **Crypto/bridge/auth cards** additionally require AR-6 explicit Architect + QA sign-off (TEST_STRATEGY §12.1).
4. **Synthetic data only (AR-4).** Every test case above must use synthetic fixtures (`example.test` domains, per-run
   generated secrets); no real credential, key, or domain anywhere.
5. **Verdict vocabulary** (§12): a card whose negative cases are missing is returned `fail` with the missing case IDs,
   never `pass`.
6. **Keep the document true.** When a test file is renamed or a decision replaces a case, update the row in the same
   PR; the validator fails on a cited path that does not exist.

---

## 8. Self-Validation

The checklist is validated mechanically with `scripts/qa/validate-checklist.mjs` (revision 1 evidence:
`tests/evidence/t_11c01f92/`; revision 2: `tests/evidence/t_615c6c79/`):

```text
node scripts/qa/validate-checklist.mjs tests/security/NEGATIVE_TEST_CHECKLIST.md
```

The validator asserts: (1) all five acceptance-criteria themes are present as sections, (2) every §6.2 A–F category is
covered by at least one case ID, (3) every case row has an owning test path, except `N/A` rows, (4) no forbidden
real-looking secret/domain appears in the document (AR-4 self-check), (5) the document references SEC-001 V1–V7 and
AR-1–AR-6, (6) every case ID has exactly one row and a Status from §2.2, with the card or reference that status
requires, and (7) every path cited by a `covered` or `partial` row exists in the repository and is not a glob.

---

## 9. Known Inconsistencies / Open Items (carried forward)

| # | Item | Source | Owner |
|---|---|---|---|
| 1 | ~~Crypto package path~~ — resolved: `packages/crypto/` on `master`. | ADR-002 / ADR-006 | closed |
| 2 | Bridge review gate: AR-6 does not cover `packages/shared/` bridge-message changes (ORG-05…07 targets live there). | ADR-005 §9.2 | Architect (TEST_STRATEGY §15.4) |
| 3 | `WEB_APP_ORIGIN` / extension-ID config — needed before ORG-01/03 can assert exact origins. | ADR-005 §10 | BR-001f t_4f42e589 |
| 4 | Fallback `SameSite=Strict` cookie contract — needed for the cookie-path negative test. | ADR-005 §3.3, §10 | BR-002a t_83dc1b35 |
| 5 | ~~Client- vs. server-side decryption~~ — resolved: client-side (ADR-007 option B); CRY-* live in `packages/crypto/tests/`. | ADR-007 §6 | closed |
| 6 | ~~Rate limiting (AUTH-16)~~ — resolved for prelogin/unlock (ADR-008 A §6); registration gap t_527182b2. | ADR-008 A §6 | t_527182b2 |
| 7 | AR-5 text still requires down migrations; MIG-02 becomes `N/A` once the forward-only amendment merges. | SEC-001 AR-5 | Architect t_80e31cae |

---

## 10. References

- `TEST_STRATEGY.md` §6 (negative-test requirements), §8 (test organization), §3.3 (security tests)
- `architecture/adr/SEC-001-threat-model.md` — vectors V1–V7, crypto decisions 1–9, **Absolute Rules AR-1…AR-6**
- `architecture/adr/ADR-002-overall-architecture.md` — boundaries, `packages/crypto/` isolation
- `architecture/adr/ADR-003-data-model.md` — ownership, permission levels, centralized authorization
- `architecture/adr/ADR-004-api-contract.yaml` — error envelope, status codes
- `architecture/adr/ADR-005-extension-bridge-protocol.md` — message types, origin validation, autofill constraints
- `architecture/adr/ADR-007-vault-key-client-availability.md` — option B: client-side derivation, client-held vault key
- `architecture/adr/ADR-008-auth-protocol-pm-v1.md` — prelogin/unlock, password change, decisions and amendments
- `architecture/adr/ADR-010-resource-secret-format.md` — resource secret payload, version and AAD
- `tests/evidence/t_72879f5b/REPORT.md` — the replay this revision is based on
- `architecture/kanban/backlog.md` — QA-001f acceptance criteria
- `PROJECT_BRIEF.md` — scope, roadmap phases, ratified decisions

---

## 11. Changelog

| Date | Change | Author |
|---|---|---|
| 2026-09-17 | Initial checklist: 5 mandated themes + §6.2 A–F, owning test paths, SEC-001 traceability | QA (QA-001f) |
| 2027-01-01 | Revision 2 (t_615c6c79): aligned with ADR-007/008/010; real test paths on `master` `19cf036`; Status column (§2.2); replaced cases N/A with their reference (AUTH-04, LEAK-05, PERM-03/04/05/08/12); adapted CRY-08, AUTH-03/12/13, PERM-11; validator checks 6–7 | QA (t_615c6c79) |

---

## 12. Review and Sign-off

| Role | Name | Date | Signature |
|---|---|---|---|
| QA | `qa` profile | 2026-09-17 | Revision 1 drafted — self-validated (evidence in `tests/evidence/t_11c01f92/`) |
| QA | `qa` profile | 2027-01-01 | Revision 2 signed — every row checked against `master` `19cf036` (evidence in `tests/evidence/t_615c6c79/`) |
| Architect | `architect` profile | 2027-01-01 | Revision 2 reviewed and signed — validator PASS (76 cases, 93 cited paths exist); gaps routed to their cards (t_b2f8021e, t_527182b2, ADR-015, BR-*) |

**Next steps:** Implementing cards (BE, FE, BR-001…BR-003, ADR-015) update
their rows to `covered` in the PR that adds the test.
