# ADR-010 — Resource secret format (pm-v1)

- **Status:** Proposed (architect, 2026-12-29). Becomes Accepted when the qa verdict on its card is `pass`.
- **Card:** t_23b5b6c2
- **Decides:** the wire and storage format of `Resource.secretCiphertext` / `secretIv` / `secretTag`
  (ADR-003 §3.3), for the web app and the browser extension.
- **Builds on:** SEC-001 Decisions 2, 4, 5 and 6 (AES-GCM, IVs, tag and AAD, memory limits), ADR-007 (vault key
  available to the client only), ADR-008 (pm-v1 key hierarchy).
- **Original design.** No reference product format is reused.

## Context

ADR-003 says the secret is an AEAD blob, and SEC-001 D5 says AAD should bind it to its context. Neither fixes the
plaintext encoding, the AAD bytes or the module that owns the construction. FE-003d (decrypt), FE-003e (encrypt),
FE-003i and the extension would otherwise each choose one, and the choices would drift. This ADR makes the choice once.
It only uses standard primitives that are already in the project (WebCrypto AES-256-GCM). No new cryptography.

## Decision

1. **Key: the unwrapped vault key, never the HKDF key.** ADR-008 uses the name `vaultKey` for two different keys:
   - the **HKDF key** derived from the master password (ADR-008 A §1, `deriveClientKeys`). It only wraps and unwraps
     the vault key, and it changes on every master-password change;
   - the **vault key**: the random 32-byte key drawn at registration and returned by `unwrapVaultKey`
     (ADR-008 A §3.2). It is the `vaultKey` held by `SessionProvider`. It does not change when the password changes,
     because a password change only re-wraps it (ADR-008 B §2).

   Resource secrets are encrypted under the **vault key** only. Encrypting under the HKDF key would succeed, but every
   secret would become unreadable after the next password change. The primitives in §8 therefore reject a key whose
   usages include `wrapKey` or `unwrapKey` (the HKDF key carries `unwrapKey`; the vault key carries only `encrypt`
   and `decrypt`), and their tests cover it. No per-resource key in pm-v1.
2. **Cipher.** AES-256-GCM, 128-bit tag. A fresh 12-byte IV from `crypto.getRandomValues` for every encryption,
   including every re-encryption on edit. IVs are never derived or reused.
3. **Storage.** WebCrypto returns `ciphertext || tag`. The client splits it: the last 16 bytes go to `secretTag`, the
   rest to `secretCiphertext`. `secretIv` holds the 12-byte IV. All three travel as standard padded base64
   (ADR-008 A §1.4). This is the same layout as the wrapped vault key. The legacy column `secretNonce`
   (`resources.secret_nonce`, ADR-003) is not used under pm-v1: it stays null, and nothing writes a second IV there.
4. **AAD.** The ASCII bytes of `pm-v1/resource-secret/` followed by the resource id, in its canonical lowercase
   36-character UUID form. Example shape: `pm-v1/resource-secret/<uuid>`. That is 58 bytes for every resource, so the
   encoding has no ambiguity. A ciphertext copied to another resource fails the tag check (SEC-001 D5).
   **General rule:** every ciphertext under the vault key carries its own `pm-v1/<purpose>/` AAD prefix, so blobs of
   different purposes (for example the opt-in encrypted metadata of ADR-003) can never be read as one another.
5. **Resource id is chosen by the client.** The client needs the id before it can encrypt. `POST /api/v1/resources`
   therefore requires an `id` field: a UUID v4 generated with `crypto.randomUUID()`, canonical lowercase. The server
   rejects a missing or malformed id with 400 and an id that already exists with 409. It never replaces the client id
   with its own.
6. **Plaintext.** UTF-8 JSON object with a version field: `{"v":1,"password":"<string>"}`. Unknown keys are kept as-is
   when the client re-encrypts, so later versions can add fields (notes, TOTP, custom fields) without a format change.
   A decrypted object without `"v":1` is an error, not a guess.
7. **Failure.** Any decryption failure (bad tag, wrong AAD, malformed JSON, wrong version) surfaces as one generic
   error, "decryption failed", with no partial plaintext (SEC-001 D5).
8. **Ownership.** The construction lives in `@password-manager/crypto/client` only, as one pair of functions:
   `encryptResourceSecret(vaultKey, resourceId, payload)` and `decryptResourceSecret(vaultKey, resourceId, blob)`.
   The web app and the extension import them and never call AES-GCM for secrets themselves. `Uint8Array` buffers
   holding plaintext are zeroed after use. JavaScript strings (the JSON text, the password) cannot be zeroed: this is
   the limitation SEC-001 D6 already accepts, and no card may promise more.
9. **Server-side checks.** On POST and PATCH the server checks sizes after strict base64 decoding: `secretIv` is
   exactly 12 bytes, `secretTag` exactly 16 bytes, and `secretCiphertext` at least 1 byte (the existing body-size
   limit bounds it). Anything else is a 400 naming the field.
10. **IV collision (SEC-001 D4).** The server enforces that a `secretIv` is unique within a vault, with a unique index
    on (vault, secretIv). A POST or PATCH that reuses an IV already stored in the same vault is rejected with 409 and
    logged as a security event, without any secret material in the log. With random 96-bit IVs a collision should
    never happen, so a hit points to a broken client or an attack. This check is the "log and alert" D4 requires.

## Consequences

- Backend changes: `POST /resources` requires a client id (§5), plus the size checks (§9) and the IV uniqueness index
  (§10). The existing API tests that post opaque blobs must send an id and distinct IVs.
- Existing dev databases hold secrets with no AAD. They are test data and are not migrated: reset dev databases, as
  for the pm-v1 migration.
- A future version (sharing, per-resource keys) needs a new AAD prefix, for example `pm-v2/...`. The `v` field and the
  prefix keep old and new blobs apart.
- **Accepted limitation, rollback.** The AAD does not stop a malicious server from returning an older ciphertext of
  the same resource, since that blob is valid for the same id. Detecting it would need a version counter checked by
  the client. That is out of scope for pm-v1: the threat model (SEC-001) does not cover an actively malicious server
  rewriting history.

## Alternatives rejected

- **AAD = vaultId.** Only blocks copying between vaults. There is one vault per user in pm-v1, so it blocks almost
  nothing.
- **No AAD.** Goes against SEC-001 D5.
- **AAD also covering the uri and other plaintext metadata.** Every metadata edit (rename, move to a folder, new uri)
  would force a re-encryption of the secret, and a stale uri would make the secret unreadable. The extension does not
  rely on the stored uri for safety: autofill is gated by the origin check of ADR-005.
- **Create, then PATCH the secret.** Two requests, and the resource exists for a moment with no valid secret.
- **Raw UTF-8 password as plaintext.** No room for the extra secret fields the brief plans.
