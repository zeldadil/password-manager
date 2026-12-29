# Evidence — BE-OPB-6 (t_b3c518e5): POST /auth/change-password on pm-v1

Normative reference: `architecture/adr/ADR-008-auth-protocol-pm-v1.md` (on master since d0e53ff).
Part C overrides A and B. Synthetic data only. No proof, key, or master password appears in this
directory.

## What was built

| Piece | File |
|---|---|
| Route `POST /auth/change-password` (C §6, one request) | `apps/services/api/src/auth/change-password.ts` |
| Strict body validation (7 fields, registration sizes) | `apps/services/api/src/auth/change-password-body.ts` |
| Shared old-proof check, moved out of unlock unchanged (B §1 "exactly as unlock") | `apps/services/api/src/auth/verify-proof.ts` |
| Migration `users.token_gen INTEGER NOT NULL DEFAULT 0` (C §9) | `apps/services/api/migrations/0004_be_opb6_token_gen.sql` |
| `token_gen` + `jti` in access JWTs, `token_gen` prefix in refresh tokens, checks (B §5) | `apps/services/api/src/auth/jwt.ts`, `refresh.ts`, `unlock.ts` |

## Acceptance criteria → tests

### AC1 — one request, old proof checked as at unlock, B §4 updates in ONE transaction

- `tests/auth/change-password.test.ts`:
  - real pm-v1 client flow (Argon2id → HKDF → HMAC through `@password-manager/crypto/client`).
    After the change, the new password unlocks and the client unwraps the same vault key. The old
    password gets 401.
  - B §4: every column is replaced (`verifier_secret`, `server_salt` (fresh, 32 B),
    `verifier_hash = HMAC(server_salt, newAuthProof)`, the three vault-key columns).
    `failed_attempts = 0`, `locked_until = NULL`, `token_gen + 1`. `salt` and `kdf_params` are
    untouched.
  - wrong proof, unknown account and locked account all return the unlock 401 body
    (byte-identical). Unlock and change-password share one failure counter. 5 failures lock both
    routes.
  - two concurrent changes with the same old proof: exactly one 200, one 401.
  - 17 malformed-body cases → 400 naming the field. The 400 is the same whether or not the
    account exists, and the state is untouched.
- `tests/auth/change-password-body.unit.test.ts`: validation unit tests.

### AC2 — migration + `token_gen` in tokens + rejection of older tokens

- `tests/migration-be-opb6.test.ts`: the SQL is exactly one `ALTER TABLE users ADD token_gen
  integer DEFAULT 0 NOT NULL`. It applies on an empty DB, and on a previous-schema DB that holds
  rows (backfilled to 0, every other value byte-exact). Other tables and indexes are untouched.
- `tests/auth/token-gen.unit.test.ts`: JWT carries `token_gen` + unique `jti`. A signed token
  without `token_gen`/`jti`, or with a non-integer one, is rejected (fail closed). The refresh token
  shape is `<token_gen>.<64 hex>`.
- `tests/auth/token-gen.test.ts`: after a change, every token issued before it is refused, on
  every path: `/api/v1/folders`, `/auth/status`, `/auth/lock` (access) and `/auth/refresh`
  (refresh, nothing rotated). This holds for several sessions and for a refreshed pair. Tokens
  issued after the change carry the new generation and work. A forged-but-signed JWT with a
  stale, ahead or missing `token_gen` is refused. A refresh token with an edited prefix is refused,
  and so is a legacy bare-hex one. A failed change revokes nothing.

### AC3 — replay, old tokens, mid-transaction failure, `newAuthProof` never stored or logged

- Replay: `change-password.test.ts` checks that the old `oldAuthProof` is refused at unlock and at
  change-password, and that a replay of the same change request is refused.
- Old tokens: `token-gen.test.ts` (above).
- Mid-transaction failure: `change-password-security.test.ts`. An SQLite trigger aborts the B §4
  UPDATE after the old proof matched and after the counter reset already ran in the same
  transaction. Afterwards the whole user row equals the snapshot from before, including
  `failed_attempts = 2` (the reset was rolled back). The old proof still unlocks, the new one does
  not, old tokens still work, and the 500 response carries none of the request values. A second
  fault point (`BEFORE UPDATE OF vault_key_tag`) gives the same result.
- Never stored: after a change, every cell of every table is scanned for the bytes of
  `newAuthProof`/`oldAuthProof` (raw, base64, base64url, hex). Only `HMAC(new server_salt,
  newAuthProof)` is stored.
- Never logged: a trace-level capture since `createServer` is scanned for every proof the suite
  sent, on the 200, 401, 400 and 500 paths. An `onResponse` probe shows both proofs are removed
  from `request.body` before any later hook.
- C §8: `unlockVaultKey`/`deriveVaultKey`/`registerMasterPassword` are never called. The
  computation is HMAC(old salt) + `timingSafeEqual` + `randomBytes(32)` + HMAC(new salt). A wrong
  proof does no extra work.

## Runs (branch `backend/t_b3c518e5-change-password`)

| Check | Result |
|---|---|
| `apps/services/api`: `npx tsc --noEmit` | clean |
| `apps/services/api`: `npx vitest run` | 929/929 passed, 39 files (master at e607256: 813/813, 33 files) |
| per-test list of the new and changed suites | `api-test-run.txt` (177 passed, 0 failed) |
| mutation run, `bash tests/evidence/t_b3c518e5/mutants.sh` | 16/16 killed: `mutants-output.txt`. Source restored and checked with `diff -r` |
| root `pnpm run test:integration:web` | 13 passed, 5 skipped (the skips already exist on master) |
| `apps/web`: `npx vitest run` | 487/487 passed |
| `apps/services/api`: `pnpm build` | clean |
| `node scripts/qa/scan-test-data.mjs` | 14 findings, the same per-file FAIL list as master (baseline 14) |
| `gitleaks detect --log-opts=origin/master..HEAD --redact` (repo `.gitleaks.toml`) | 0 findings |
| `drizzle-kit generate` re-run | "No schema changes" |

## Implementation decisions (for review)

1. **The refresh token carries `token_gen` as a prefix** (`<token_gen>.<64 hex>`). A §3.2 makes
   the refresh token opaque, and C §9 allows exactly one new column (`users.token_gen`), so there
   is no `token_gen` column on `refresh_tokens`. The server stores only the HMAC of the whole
   string, so editing the prefix gives a token that matches no row. This is an encoding choice, not
   a cryptographic construction. A token without the prefix (issued before this change) is refused,
   and users simply unlock again.
2. **The access JWT claims are named `token_gen` and `jti`**, after B §5.
3. **Validation uses strict equality** (`token_gen !== current` → reject). B §5 says "reject `<`".
   A value above the current one cannot have been issued by this server, so rejecting it too is
   stricter, never looser (mutant M3 pins it).
4. **No bearer token is required on `/auth/change-password`.** C §6 defines the body, and
   `oldAuthProof` authenticates the call exactly as at unlock. No access token is required on top.
5. **Verification and update share one transaction** (`verifyAuthProofTx` + the UPDATE in one
   `db.transaction`). B §4 requires the update to be atomic, and sharing the transaction also
   closes the verify→update race (the concurrency test, mutant M16).
6. **The response returns no tokens** (B §6). The client unlocks again with the new password.
