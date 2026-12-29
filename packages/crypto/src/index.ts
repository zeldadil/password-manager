/** @fileoverview Crypto primitives for the Secure Password Manager.

 * Implements SEC-001 / ADR-002 cryptographic decisions:
 *   - Decision 1: Argon2id KDF (memory=64MB, iterations=3, parallelism=4, hashLength=32)
 *   - Decision 2: AES-256-GCM AEAD (12-byte random nonce, 16-byte auth tag)
 *   - Decision 3: Key hierarchy — master password → KDF → vault key → AEAD → vault data
 *
 * AR-1: All constructions use peer-reviewed libraries (argon2 npm binding,
 * Node.js crypto for AES-GCM). No home-grown crypto.
 * AR-2: No real secrets in this file — all constants are parameters, all
 *        test data is synthetic.
 * AR-3: Positive + negative tests in tests/crypto.test.ts.
 */

import argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { encrypt, decrypt } from './aead';
import { KDF_PARAMS, type StoredKdfParams } from './kdf-params';

// ─── KDF parameters (SEC-001 Decision 1) ──────────────────────────────────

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

/** Shape of the full user KDF record stored in the DB.

 * Matches the `users` table columns: salt, kdfParams, vaultKeyEncrypted,
 * vaultKeyIv, vaultKeyTag.
 */
export interface KdfRegistrationRecord {
  kdfParams: StoredKdfParams;
  salt: Buffer;
  vaultKeyEncrypted: Buffer;
  vaultKeyIv: Buffer;
  vaultKeyTag: Buffer;
}

// ─── KDF ───────────────────────────────────────────────────────────────────

export async function deriveVaultKey(
  masterPassword: Buffer,
  salt: Buffer,
  params: StoredKdfParams = KDF_PARAMS,
): Promise<Buffer> {
  const hash = await argon2.hash(masterPassword, {
    type: argon2.argon2id,
    memoryCost: params.memory,
    timeCost: params.iterations,
    parallelism: params.parallelism,
    hashLength: params.hashLength,
    salt,
    raw: true,
  });
  return Buffer.from(hash);
}

// ─── Registration flow (SEC-001 Decision 6, step 1) ───────────────────────

export async function registerMasterPassword(
  masterPassword: Buffer,
  _userId?: string,
): Promise<KdfRegistrationRecord> {
  const salt = randomBytes(16);
  const vaultKey = await deriveVaultKey(masterPassword, salt);
  // Self-wrap: encrypt vault key with itself, no AAD.
  const { ciphertext, iv, tag } = encrypt(vaultKey, vaultKey);
  return {
    kdfParams: { ...KDF_PARAMS },
    salt,
    vaultKeyEncrypted: ciphertext,
    vaultKeyIv: iv,
    vaultKeyTag: tag,
  };
}

// ─── Unlock flow (SEC-001 Decision 6, step 2) ─────────────────────────────

export async function unlockVaultKey(
  masterPassword: Buffer,
  record: KdfRegistrationRecord,
): Promise<Buffer> {
  const candidateKey = await deriveVaultKey(
    masterPassword,
    record.salt,
    record.kdfParams,
  );
  return decrypt(
    candidateKey,
    record.vaultKeyEncrypted,
    record.vaultKeyIv,
    record.vaultKeyTag,
  );
}

// ─── Barrel exports ─────────────────────────────────────────────────────────

/** AEAD (AES-256-GCM) primitives. */
export { encrypt, decrypt } from './aead';

/** Vault encryption — BE-003a: single vault per user, AEAD with vault key. */
export * from './vault';

/** JWT signing and verification utilities. */
export * from './jwt';

// pm-v1 client derivation (ADR-008 A §1 + C §1) is deliberately NOT re-exported
// here: it lives behind the browser-safe entry `@password-manager/crypto/client`
// (src/client-derivation.ts). The server runs no key derivation on any auth path
// (ADR-008 C §8), so the server barrel does not offer it.
