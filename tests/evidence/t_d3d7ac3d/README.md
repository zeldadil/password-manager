# Evidence — t_d3d7ac3d (BE-OPB-3): `POST /auth/register` on pm-v1

Normative reference: `architecture/adr/ADR-008-auth-protocol-pm-v1.md`: Part A §2.1, §2.2 and §2.3,
with Part C taking precedence. Part C changes nothing in §2.

All data is synthetic: random bytes generated at test time, and only `.test` domains. No value of
`authProof`, `serverSalt`, `verifierHash` or any key appears in these files. Test names only.

## Files

| File | Content |
|---|---|
| `vitest-register-verbose.txt` | Verbose run of `tests/auth/register.test.ts` (integration + security) and `tests/auth/register-body.unit.test.ts`: 101 tests, all pass |
| `vitest-api-full.txt` | Full `apps/services/api` suite: 29 files, 726 tests, all pass |
| `web-integration.txt` | `pnpm run test:integration:web` (real API server): 3 files, 18 tests, all pass |
| `typecheck.txt` | `pnpm typecheck` (api), exit 0 |
| `mutation-checks.sh` / `mutation-checks.txt` | 13 hand-written mutants of the implementation; 12 killed, 1 equivalent (explained below) |
| `scan-test-data.txt` | `node scripts/qa/scan-test-data.mjs`: 14 findings, the same count as the master baseline. None are in files added or changed by this card. |
| `gitleaks.txt` | `gitleaks detect --log-opts=origin/master..HEAD --redact` on the branch range |

## Acceptance criteria → tests

**AC1: body per A §2.1, no password field, strict validation, 409 on duplicates** (`register.test.ts`)

- The legacy `{ masterPassword, email, username }` body returns 400 with `field = /masterPassword`.
- A valid pm-v1 body plus `password` returns 400 (`/password`). A valid body plus `masterPassword`
  returns 400. Any unknown field (including a client `serverSalt`) returns 400.
- Each of the 9 required fields, when missing, returns 400.
- `kdfParams` must deep-equal `KDF_PARAMS`. Each of these returns 400: weaker or stronger
  `memory`, `iterations` 2, `parallelism` 1, `hashLength` 16, `argon2i`, `Argon2id` (case),
  `"65536"` as a string (no Ajv coercion), `3.5`, an extra key, a missing key, null, an array, a
  string. Reordered keys are accepted.
- Exact decoded sizes: salt 16, verifierSecret 32, authProof 32, vaultKeyIv 12, vaultKeyTag 16,
  and vaultKeyEncrypted 32 (see the open point below). For each field, n−1 bytes, n+1 bytes, an
  empty string and a non-string each return 400.
- Strict base64 (A §1.4): each of these returns 400: missing padding, the base64url alphabet,
  embedded whitespace, invalid characters, non-canonical padding bits.
- Every 400 is an ADR-004 error envelope that names the field. No rejected request writes a row.
- A duplicate email returns 409, including a case-only difference. The same holds for username. A
  race past the pre-checks returns 409, not 500: the UNIQUE constraint decides, the transaction
  rolls back, and no orphan vault is left.

**AC2: serverSalt (32 B, CSPRNG) and verifierHash = HMAC-SHA256(serverSalt, authProof); authProof discarded**

- `server_salt` is 32 bytes. `verifier_hash` is recomputed independently with
  `createHmac('sha256', serverSalt).update(authProof)` and matches.
- Negative tests: `verifier_hash` matches none of these: a proof with one bit flipped, swapped
  key/message, plain SHA-256 (the superseded condition 3), SHA-256(serverSalt‖authProof),
  truncated HMAC-SHA512, or authProof itself.
- The same authProof registered on two accounts gives two different serverSalt values and two
  different verifierHash values, so the salt is fresh for each registration.
- Security test: the server logger captures every line at level `trace`, and `console.*` is spied
  on. The test drives a 201, a 409 and a 400, all carrying the same authProof. It then asserts
  that authProof, in raw bytes, base64, base64url, hex and HEX, appears in none of these places:
  any column of the user row, the SQLite file on disk (plus WAL/journal), any reply, any log line.
  The log assertion is non-vacuous: it checks that the capture recorded the 201, 409 and 400
  lines.

**AC3: 201 per A §2.3 with no secret material**

- The reply keys are exactly `email`, `id`, `kdfParams` and `username`. `id` is a UUID v4, and
  `kdfParams` equals `KDF_PARAMS`.
- The reply contains none of the submitted binary values in any encoding, and has no
  salt, serverSalt, verifierHash, verifierSecret or authProof key. The 201 response schema sets
  `additionalProperties: false`, so Fastify drops any extra key. The mutant "serverSalt leaked in
  201" is killed.

## Mutation checks (`mutation-checks.txt`)

Killed: plain SHA-256 instead of HMAC · swapped HMAC key/message · constant serverSalt · 16-byte
serverSalt · authProof stored as verifierHash · request body logged · password/unknown-field
rejection removed · loose `!=` kdfParams equality · canonical base64 round-trip removed · IV size 16 ·
unique-violation mapped to 500 · serverSalt added to the 201 reply.

Equivalent (survives by design): removing the email pre-check. The UNIQUE constraint on
`users.email` still returns 409 through the race handler. The pre-check exists to give a precise
message, not to provide security.

## Open point for architect: size of `vaultKeyEncrypted`

A §2.1 fixes the sizes of salt, verifierSecret, authProof, IV and tag, but gives no size for
`vaultKeyEncrypted`. The server requires exactly 32 bytes. That is the size the merged pm-v1
client already enforces when it unwraps the key (`unwrapVaultKey` checks `PM_V1_SIZES.vaultKey`
in `packages/crypto/src/client-derivation.ts`). A 32-byte AES-256-GCM vault key produces 32
ciphertext bytes, and the 16-byte tag travels separately. Any other length would create an account
that can never be unlocked. This is input validation aligned with an existing frozen constant, not
a new construction. If architect wants a different rule, the constant `REGISTER_SIZES.vaultKeyEncrypted`
in `apps/services/api/src/auth/register-body.ts` is the single place to change.

## Transitional test helper (until BE-OPB-5, t_ee73a91a)

`POST /auth/unlock` is still the legacy master-password route, and BE-OPB-5 replaces it. Existing
suites that need a working unlock register through
`tests/helpers/pm-v1-register.ts → legacyUnlockCompatRegisterBody()`. That helper sends a valid
pm-v1 body whose wrapped vault key is the record from the existing, unchanged
`registerMasterPassword()`. Its `authProof` is random. This is not new crypto. It moves into the
test the call that the old route used to make on the server. BE-OPB-5 removes the helper.
