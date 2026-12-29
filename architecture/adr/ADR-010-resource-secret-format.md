# ADR-010 — Resource secret format (pm-v1)

- **Status:** Proposed (architect, 2026-12-29). Becomes Accepted when the qa verdict on its card is `pass`.
- **Card:** t_23b5b6c2
- **Decides:** the wire and storage format of `Resource.secretCiphertext` / `secretIv` / `secretTag`
  (ADR-003 §3.3), for the web app and the browser extension.
- **Builds on:** SEC-001 Decision 5 (AES-GCM tag, AAD binding), ADR-007 (vault key available to the client only),
  ADR-008 (pm-v1: the session `vaultKey` is a non-extractable AES-256-GCM CryptoKey, unwrapped client-side).
- **Original design.** No reference product format is reused.

## Context

ADR-003 says the secret is an AEAD blob, and SEC-001 D5 says AAD should bind it to its context. Neither fixes the
plaintext encoding, the AAD bytes or the module that owns the construction. FE-003d (decrypt), FE-003e (encrypt),
FE-003i and the extension would otherwise each choose one, and the choices would drift. This ADR makes the choice once.
It only uses standard primitives that are already in the project (WebCrypto AES-256-GCM). No new cryptography.

## Decision

1. **Key.** The session `vaultKey` from ADR-008 (non-extractable AES-256-GCM CryptoKey, usages encrypt/decrypt).
   No per-resource key in pm-v1.
2. **Cipher.** AES-256-GCM, 128-bit tag. A fresh 12-byte IV from `crypto.getRandomValues` for every encryption,
   including every re-encryption on edit. IVs are never derived or reused.
3. **Storage.** WebCrypto returns `ciphertext || tag`. The client splits it: the last 16 bytes go to `secretTag`, the
   rest to `secretCiphertext`. `secretIv` holds the 12-byte IV. All three travel as standard padded base64
   (ADR-008 A §1.4). This is the same layout as the wrapped vault key.
4. **AAD.** The ASCII bytes of `pm-v1/resource-secret/` followed by the resource id, in its canonical lowercase
   36-character UUID form. Example shape: `pm-v1/resource-secret/<uuid>`. A ciphertext copied to another resource fails
   the tag check (SEC-001 D5).
5. **Resource id is chosen by the client.** The client needs the id before it can encrypt. `POST /api/v1/resources`
   therefore requires an `id` field: a UUID v4 generated with `crypto.randomUUID()`. The server rejects a missing or
   malformed id with 400 and an id that already exists with 409. It never replaces the client id with its own.
6. **Plaintext.** UTF-8 JSON object with a version field: `{"v":1,"password":"<string>"}`. Unknown keys are kept as-is
   when the client re-encrypts, so later versions can add fields (notes, TOTP, custom fields) without a format change.
   A decrypted object without `"v":1` is an error, not a guess.
7. **Failure.** Any decryption failure (bad tag, wrong AAD, malformed JSON, wrong version) surfaces as one generic
   error, "decryption failed", with no partial plaintext (SEC-001 D5).
8. **Ownership.** The construction lives in `@password-manager/crypto/client` only, as one pair of functions:
   `encryptResourceSecret(vaultKey, resourceId, payload)` and `decryptResourceSecret(vaultKey, resourceId, blob)`.
   The web app and the extension import them and never call AES-GCM for secrets themselves. Plaintext buffers are
   zeroed after use, as `wrapVaultKey` does.

## Consequences

- One backend change: `POST /resources` requires a client id (rule 5). The existing API tests that post opaque blobs
  must send an id.
- Existing dev databases hold secrets with no AAD. They are test data and are not migrated: reset dev databases, as
  for the pm-v1 migration.
- A future version (sharing, per-resource keys) needs a new AAD prefix, for example `pm-v2/...`. The `v` field and the
  prefix keep old and new blobs apart.

## Alternatives rejected

- **AAD = vaultId.** Only blocks copying between vaults. There is one vault per user in pm-v1, so it blocks almost
  nothing.
- **No AAD.** Goes against SEC-001 D5.
- **Create, then PATCH the secret.** Two requests, and the resource exists for a moment with no valid secret.
- **Raw UTF-8 password as plaintext.** No room for the extra secret fields the brief plans.
