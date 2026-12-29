/** @fileoverview pm-v1 client-side key derivation (ADR-008 Part A §1 + Part C §1/§5).
 *
 * Runs in the CLIENT (web app, extension). Browser-safe: the only imports are the
 * import-free `./kdf-params` and the pinned `argon2-browser` (ADR-009); every other
 * primitive is WebCrypto (`globalThis.crypto.subtle`, available in browsers and in
 * Node >= 22). Never import `node:*` or the native `argon2` binding here.
 *
 *   masterPassword ──NFC (C §1)──► UTF-8 bytes
 *        │
 *        ▼  Argon2id(salt = user.salt, KDF_PARAMS)                       (A §1.1)
 *   argon2Output (32 B, IKM)
 *        ├─ HKDF-SHA256(salt = user.salt, info = "pm-v1/vault-encryption-key", L = 32) ► vaultKey
 *        └─ HKDF-SHA256(salt = user.salt, info = "pm-v1/auth-verifier",        L = 32) ► authVerifierKey
 *                                                                        (A §1.2, C §5)
 *   authProof = HMAC-SHA256(authVerifierKey, verifierSecret)             (A §1.3)
 *
 * Key handling (AR-2, card t_7a8b2791 AC3):
 *   - `vaultKey` and `authVerifierKey` only ever exist as NON-extractable WebCrypto
 *     keys; their bytes are never visible to JavaScript, so no caller can export,
 *     log or persist them.
 *   - `authVerifierKey` never leaves `deriveClientKeys`.
 *   - `authProof` (32 B) is the only derived value returned as bytes: it is the one
 *     value the protocol sends to the server (A §1.3). Callers must not log it.
 *   - The password bytes and `argon2Output` are zeroed after use (best effort: the
 *     JS string itself and the WASM heap copy inside argon2-browser cannot be wiped).
 *   - The unwrapped vault key is returned as a NON-extractable AES-GCM key.
 *   - At a password change, `rewrapVaultKey` (B §2) moves the wrapped vault key
 *     from the old `vaultKey` to the new one; its plaintext bytes never leave the
 *     function and are zeroed before it returns.
 *
 * AR-1: no home-grown crypto — Argon2id from argon2-browser, HKDF/HMAC/AES-GCM from
 * WebCrypto. AR-4: no real secret appears in this file.
 */

/// <reference path="./argon2-browser-ambient.ts" />
import argon2 from 'argon2-browser';
import { KDF_PARAMS } from './kdf-params';

// ─── Frozen pm-v1 constants ─────────────────────────────────────────────────

/** HKDF info string for the vault-encryption key (ADR-008 A §1.2). Byte-exact ASCII,
 * no trailing NUL. FROZEN: changing it invalidates every account (AR-6, new protocol
 * version). */
export const PM_V1_INFO_VAULT_ENCRYPTION_KEY = 'pm-v1/vault-encryption-key' as const;

/** HKDF info string for the auth-verifier key (ADR-008 A §1.2). FROZEN, see above. */
export const PM_V1_INFO_AUTH_VERIFIER = 'pm-v1/auth-verifier' as const;

/** Byte sizes fixed by ADR-008 A §2.1. */
export const PM_V1_SIZES = Object.freeze({
  salt: 16,
  verifierSecret: 32,
  authProof: 32,
  vaultKey: 32,
  vaultKeyIv: 12,
  vaultKeyTag: 16,
} as const);

// ─── Types ──────────────────────────────────────────────────────────────────

/** WebCrypto key handle, typed without depending on the DOM or Node lib typings. */
export type ClientCryptoKey = Awaited<ReturnType<SubtleCrypto['importKey']>>;
type SubtleCrypto = typeof globalThis.crypto.subtle;

/** Output of the client derivation. */
export interface ClientKeys {
  /** AES-256-GCM key (HKDF info "pm-v1/vault-encryption-key"). Non-extractable;
   * usages: `encrypt` (wrap), `unwrapKey` (unlock) and `decrypt` (re-wrap at a
   * password change, B §2). Never transmitted. */
  vaultKey: ClientCryptoKey;
  /** HMAC-SHA256(authVerifierKey, verifierSecret), 32 bytes. The only derived value
   * that leaves the client (A §1.3). Never log it. */
  authProof: Uint8Array;
}

/** Wrapped vault key as carried on the wire / stored (A §2.1, §4.1). Raw bytes; the
 * base64 wire encoding is the caller's concern. */
export interface WrappedVaultKey {
  vaultKeyEncrypted: Uint8Array;
  /** 12 bytes, fresh CSPRNG value per wrap. */
  vaultKeyIv: Uint8Array;
  /** 16 bytes (128-bit GCM tag). */
  vaultKeyTag: Uint8Array;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error('pm-v1: WebCrypto (crypto.subtle) is not available');
  return s;
}

const encoder = new TextEncoder();

/** Defensive copy into a fresh ArrayBuffer-backed array (also satisfies BufferSource). */
function copyBytes(b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(b.byteLength);
  out.set(b);
  return out;
}

function requireBytes(name: string, value: unknown, length?: number): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new TypeError(`pm-v1: ${name} must be a Uint8Array`);
  if (length !== undefined && value.byteLength !== length) {
    throw new RangeError(`pm-v1: ${name} must be ${length} bytes`);
  }
  return value;
}

// ─── Step 0 — Unicode normalization (ADR-008 C §1) ─────────────────────────

/** NFC-normalize the master password and return its UTF-8 bytes (ADR-008 C §1,
 * overriding A §1.4). The caller owns the returned buffer and should zero it. */
export function encodeMasterPassword(masterPassword: string): Uint8Array {
  if (typeof masterPassword !== 'string') throw new TypeError('pm-v1: masterPassword must be a string');
  return encoder.encode(masterPassword.normalize('NFC'));
}

// ─── Step 1 — Argon2id (ADR-008 A §1.1) ────────────────────────────────────

async function argon2id(passwordBytes: Uint8Array, salt: Uint8Array): Promise<Uint8Array> {
  // KDF_PARAMS is the single source (src/kdf-params.ts); argon2-browser only knows
  // its own enum, so refuse anything that is not the frozen algorithm.
  if (KDF_PARAMS.algorithm !== 'argon2id') {
    throw new Error(`pm-v1: unexpected KDF algorithm ${KDF_PARAMS.algorithm}`);
  }
  // argon2-browser hard-codes Argon2 v1.3 (= ARGON2_VERSION); the conformance
  // checks (unit + Playwright) prove it against RFC 9106 §5.3.
  const { hash } = await argon2.hash({
    pass: passwordBytes,
    salt,
    time: KDF_PARAMS.iterations,
    mem: KDF_PARAMS.memory,
    parallelism: KDF_PARAMS.parallelism,
    hashLen: KDF_PARAMS.hashLength,
    type: argon2.ArgonType.Argon2id,
  });
  if (!(hash instanceof Uint8Array) || hash.byteLength !== KDF_PARAMS.hashLength) {
    throw new Error('pm-v1: Argon2id returned an unexpected output');
  }
  return hash;
}

// ─── Step 2 — HKDF-SHA256 (RFC 5869, ADR-008 A §1.2) ──────────────────────

function hkdfParams(salt: Uint8Array, info: Uint8Array) {
  return { name: 'HKDF', hash: 'SHA-256', salt: copyBytes(salt), info: copyBytes(info) } as const;
}

async function importHkdfIkm(ikm: Uint8Array): Promise<ClientCryptoKey> {
  // importKey takes its own copy of keyData when called, so this local copy is wiped afterwards.
  const raw = copyBytes(ikm);
  try {
    return await subtle().importKey('raw', raw, 'HKDF', false, ['deriveBits', 'deriveKey']);
  } finally {
    raw.fill(0);
  }
}

/** HKDF-SHA256 (RFC 5869, extract + expand) over WebCrypto, returning `length` bytes.
 *
 * Generic primitive — exported so the RFC 5869 test vectors can be checked against
 * the exact HKDF parameter construction used by `deriveClientKeys`. The pm-v1 keys
 * themselves are never produced through this function (they are derived straight
 * into non-extractable keys). */
export async function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  length: number,
): Promise<Uint8Array> {
  requireBytes('ikm', ikm);
  requireBytes('salt', salt);
  requireBytes('info', info);
  if (!Number.isInteger(length) || length < 1 || length > 255 * 32) {
    throw new RangeError('pm-v1: HKDF length out of range');
  }
  const base = await importHkdfIkm(ikm);
  return new Uint8Array(await subtle().deriveBits(hkdfParams(salt, info), base, length * 8));
}

// ─── Full derivation (A §1.1 → §1.3) ────────────────────────────────────────

/** Derive the pm-v1 client keys from the master password.
 *
 * @param masterPassword  as typed by the user; NFC-normalized here (C §1).
 * @param salt            `user.salt`, 16 bytes (from prelogin / generated at registration).
 * @param verifierSecret  `user.verifierSecret`, 32 bytes (from prelogin / generated at registration).
 */
export async function deriveClientKeys(
  masterPassword: string,
  salt: Uint8Array,
  verifierSecret: Uint8Array,
): Promise<ClientKeys> {
  requireBytes('salt', salt, PM_V1_SIZES.salt);
  requireBytes('verifierSecret', verifierSecret, PM_V1_SIZES.verifierSecret);

  const passwordBytes = encodeMasterPassword(masterPassword);
  let argon2Output: Uint8Array | undefined;
  try {
    argon2Output = await argon2id(passwordBytes, salt);
    const ikm = await importHkdfIkm(argon2Output);
    const s = subtle();

    // Both HKDF calls use salt = user.salt (A §1.2, C §5). L = 32 bytes each.
    // 'decrypt' serves rewrapVaultKey only (password change, B §2).
    const vaultKey = await s.deriveKey(
      hkdfParams(salt, encoder.encode(PM_V1_INFO_VAULT_ENCRYPTION_KEY)),
      ikm,
      { name: 'AES-GCM', length: PM_V1_SIZES.vaultKey * 8 },
      false,
      ['encrypt', 'decrypt', 'unwrapKey'],
    );
    // `length` is mandatory: WebCrypto's HMAC default is the hash block size (64 B),
    // while A §1.2 fixes L = 32.
    const authVerifierKey = await s.deriveKey(
      hkdfParams(salt, encoder.encode(PM_V1_INFO_AUTH_VERIFIER)),
      ikm,
      { name: 'HMAC', hash: 'SHA-256', length: 256 },
      false,
      ['sign'],
    );

    // A §1.3 — authProof = HMAC-SHA256(key = authVerifierKey, message = verifierSecret).
    const authProof = new Uint8Array(await s.sign('HMAC', authVerifierKey, copyBytes(verifierSecret)));
    return { vaultKey, authProof };
  } finally {
    passwordBytes.fill(0);
    argon2Output?.fill(0);
  }
}

// ─── Vault-key wrap (A §2.1, §3.2) ─────────────────────────────────────────

const GCM_TAG_BITS = PM_V1_SIZES.vaultKeyTag * 8;

/** AES-256-GCM seal of 32 plaintext bytes under `vaultKey`: fresh random 12-byte
 * IV, 128-bit tag, no AAD. Does not copy or modify `plaintext`. */
async function sealVaultKey(
  vaultKey: ClientCryptoKey,
  plaintext: Uint8Array<ArrayBuffer>,
): Promise<WrappedVaultKey> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(PM_V1_SIZES.vaultKeyIv));
  const sealed = new Uint8Array(
    await subtle().encrypt({ name: 'AES-GCM', iv, tagLength: GCM_TAG_BITS }, vaultKey, plaintext),
  );
  // WebCrypto returns ciphertext || tag; the stored record keeps them apart (A §4.1).
  const split = sealed.byteLength - PM_V1_SIZES.vaultKeyTag;
  return {
    vaultKeyEncrypted: sealed.slice(0, split),
    vaultKeyIv: iv,
    vaultKeyTag: sealed.slice(split),
  };
}

/** ciphertext || tag, the input layout WebCrypto AES-GCM expects. */
function joinSealed(wrapped: WrappedVaultKey): Uint8Array<ArrayBuffer> {
  requireBytes('vaultKeyEncrypted', wrapped?.vaultKeyEncrypted, PM_V1_SIZES.vaultKey);
  requireBytes('vaultKeyIv', wrapped.vaultKeyIv, PM_V1_SIZES.vaultKeyIv);
  requireBytes('vaultKeyTag', wrapped.vaultKeyTag, PM_V1_SIZES.vaultKeyTag);
  const sealed = new Uint8Array(PM_V1_SIZES.vaultKey + PM_V1_SIZES.vaultKeyTag);
  sealed.set(wrapped.vaultKeyEncrypted, 0);
  sealed.set(wrapped.vaultKeyTag, PM_V1_SIZES.vaultKey);
  return sealed;
}

/** Wrap a 32-byte vault key under `vaultKey` with AES-256-GCM: fresh random 12-byte
 * IV, 128-bit tag, no AAD (A §2.1 specifies none). The caller keeps ownership of
 * `plaintextVaultKey` (it is not modified); the internal copy is zeroed. */
export async function wrapVaultKey(
  vaultKey: ClientCryptoKey,
  plaintextVaultKey: Uint8Array,
): Promise<WrappedVaultKey> {
  requireBytes('plaintextVaultKey', plaintextVaultKey, PM_V1_SIZES.vaultKey);
  const copy = copyBytes(plaintextVaultKey);
  try {
    return await sealVaultKey(vaultKey, copy);
  } finally {
    copy.fill(0);
  }
}

/** Re-wrap the vault key for a password change (ADR-008 B §2; architect decision
 * on t_a2cc6e9c): AES-256-GCM decrypt of `wrapped` under `oldVaultKey`, then
 * AES-256-GCM encrypt of the same 32 bytes under `newVaultKey` with a fresh
 * CSPRNG 12-byte IV. WebCrypto only — no new primitive.
 *
 * The session vault key is non-extractable, so `wrapKey` cannot be used; the
 * plaintext bytes exist only inside this function and the intermediate buffer
 * is zeroed before it returns, on every path. Rejects — with one generic error,
 * no cause attached — on a wrong old key or an altered ciphertext, IV or tag.
 * `wrapped` is not modified. Both keys need the usages `deriveClientKeys` gives
 * `vaultKey` (`decrypt` on the old one, `encrypt` on the new one). */
export async function rewrapVaultKey(
  oldVaultKey: ClientCryptoKey,
  newVaultKey: ClientCryptoKey,
  wrapped: WrappedVaultKey,
): Promise<WrappedVaultKey> {
  const sealed = joinSealed(wrapped);
  const iv = copyBytes(wrapped.vaultKeyIv);
  let plaintext: Uint8Array<ArrayBuffer> | undefined;
  try {
    plaintext = new Uint8Array(
      await subtle().decrypt({ name: 'AES-GCM', iv, tagLength: GCM_TAG_BITS }, oldVaultKey, sealed),
    );
    if (plaintext.byteLength !== PM_V1_SIZES.vaultKey) throw new Error('unexpected length');
    return await sealVaultKey(newVaultKey, plaintext);
  } catch {
    throw new Error('pm-v1: vault key rewrap failed');
  } finally {
    plaintext?.fill(0);
  }
}

/** Unwrap the vault key returned by `POST /auth/unlock` (A §3.2) into a
 * NON-extractable AES-256-GCM key (usages `encrypt`/`decrypt`). Rejects — with one
 * generic error — on a wrong key, an altered ciphertext, IV or tag. */
export async function unwrapVaultKey(
  vaultKey: ClientCryptoKey,
  wrapped: WrappedVaultKey,
): Promise<ClientCryptoKey> {
  const sealed = joinSealed(wrapped);
  try {
    return await subtle().unwrapKey(
      'raw',
      sealed,
      vaultKey,
      { name: 'AES-GCM', iv: copyBytes(wrapped.vaultKeyIv), tagLength: GCM_TAG_BITS },
      { name: 'AES-GCM', length: PM_V1_SIZES.vaultKey * 8 },
      false,
      ['encrypt', 'decrypt'],
    );
  } catch {
    throw new Error('pm-v1: vault key unwrap failed');
  }
}

// ─── Resource secrets (ADR-010) ─────────────────────────────────────────────
// Re-exported so `@password-manager/crypto/client` (this file) is the one client entry.
export {
  PM_V1_RESOURCE_AAD_PREFIX,
  RESOURCE_SECRET_SIZES,
  RESOURCE_SECRET_DECRYPTION_FAILED,
  encryptResourceSecret,
  decryptResourceSecret,
  type ResourceSecretPayload,
  type ResourceSecretBlob,
} from './resource-secret';
