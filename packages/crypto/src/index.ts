/** @fileoverview Server entry of the crypto package (`@password-manager/crypto`).
 *
 * Under pm-v1 the server runs no key derivation and never unwraps a vault key
 * (ADR-008 C §8). This barrel therefore offers only:
 *   - the frozen Argon2id parameters (SEC-001 Decision 1), which the API returns
 *     from /auth/prelogin and validates on /auth/register and change-password;
 *   - the AES-256-GCM AEAD primitives (SEC-001 Decision 2).
 *
 * Removed by t_5702439c (dead code, no production caller): the legacy server
 * derivation `deriveVaultKey` / `registerMasterPassword` / `unlockVaultKey`, the
 * vault-data helpers of `vault.ts`, and a second, untested JWT module (`jwt.ts`,
 * non-constant-time signature compare). The API's only JWT module is
 * `apps/services/api/src/auth/jwt.ts`. The native Argon2id reference that the
 * conformance tests need lives in `tests/helpers/native-argon2id-reference.ts`.
 * `tests/server-barrel-surface.test.ts` pins this export list and fails if any
 * of them comes back.
 *
 * AR-1: peer-reviewed constructions only (Node.js crypto for AES-GCM).
 * AR-2: no real secrets in this file.
 */

/** Argon2id KDF parameters per SEC-001 Decision 1 — defined once, in
 * `./kdf-params.ts` (import-free, so browser code and the Playwright
 * conformance check load the same object). Re-exported here unchanged.
 */
export {
  KDF_PARAMS,
  type StoredKdfParams,
  ARGON2_VERSION,
  ARGON2_BROWSER_VERSION,
} from './kdf-params';

/** AEAD (AES-256-GCM) primitives. */
export { encrypt, decrypt } from './aead';

// pm-v1 client derivation (ADR-008 A §1 + C §1) is deliberately NOT re-exported
// here: it lives behind the browser-safe entry `@password-manager/crypto/client`
// (src/client-derivation.ts). The server runs no key derivation on any auth path
// (ADR-008 C §8), so the server barrel does not offer it.
