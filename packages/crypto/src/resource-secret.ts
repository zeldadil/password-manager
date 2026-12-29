/** @fileoverview pm-v1 resource secret encryption (ADR-010 §1–§4, §6–§8).
 *
 * Runs in the CLIENT (web app, extension). Browser-safe: WebCrypto only
 * (`globalThis.crypto`), plus `btoa`/`atob`/`TextEncoder`/`TextDecoder`, which exist in
 * browsers and in Node >= 22. Never import `node:*` or the native `argon2` binding here.
 * Exposed through `@password-manager/crypto/client` only; the server barrel
 * (`src/index.ts`) does not re-export it (ADR-008 C §8, ADR-010 §8).
 *
 *   payload {v:1, password, …unknown keys kept}
 *        │  JSON.stringify → UTF-8 bytes                              (§6)
 *        ▼
 *   AES-256-GCM(key = unwrapped vault key, iv = 12 fresh random bytes,
 *               aad = ASCII "pm-v1/resource-secret/" || lowercase uuid,
 *               tag = 128 bits)                                       (§1, §2, §4)
 *        │  WebCrypto output = ciphertext || tag → split              (§3)
 *        ▼
 *   { ciphertext, iv, tag }  — standard padded base64                  (§3)
 *
 * Key: only the vault key unwrapped by `unwrapVaultKey` (usages encrypt/decrypt). A key
 * whose usages include `wrapKey` or `unwrapKey` — the HKDF key from `deriveClientKeys`
 * — is refused before any encryption (§1).
 *
 * Failure: every decryption failure (malformed blob, bad tag, wrong AAD, invalid UTF-8
 * or JSON, wrong version) throws the same `Error('decryption failed')`, with no cause
 * and no partial plaintext (§7).
 *
 * Memory: the `Uint8Array` buffers holding plaintext are zeroed after use (§8).
 * JavaScript strings (the JSON text, the password) cannot be zeroed; this module makes
 * no claim about them (SEC-001 D6).
 *
 * AR-1: no home-grown crypto — AES-GCM and the CSPRNG are WebCrypto.
 */

import type { ClientCryptoKey } from './client-derivation';

// ─── Frozen pm-v1 constants ─────────────────────────────────────────────────

/** AAD prefix for resource secrets (ADR-010 §4). Byte-exact ASCII. FROZEN: changing it
 * makes every stored secret unreadable (new protocol version, e.g. `pm-v2/...`). */
export const PM_V1_RESOURCE_AAD_PREFIX = 'pm-v1/resource-secret/' as const;

/** Byte sizes fixed by ADR-010 §2–§3. */
export const RESOURCE_SECRET_SIZES = Object.freeze({
  iv: 12,
  tag: 16,
} as const);

/** The single error message for every decryption failure (ADR-010 §7). */
export const RESOURCE_SECRET_DECRYPTION_FAILED = 'decryption failed' as const;

// ─── Types ──────────────────────────────────────────────────────────────────

/** Plaintext of a resource secret (ADR-010 §6). Keys other than `v` and `password` are
 * carried through unchanged, so later versions can add fields. */
export interface ResourceSecretPayload {
  v: 1;
  password: string;
  [key: string]: unknown;
}

/** Encrypted resource secret as carried on the wire (ADR-010 §3). All three fields are
 * standard padded base64; they map to `secretCiphertext` / `secretIv` / `secretTag`. */
export interface ResourceSecretBlob {
  ciphertext: string;
  /** 12 bytes once decoded. */
  iv: string;
  /** 16 bytes once decoded (128-bit GCM tag). */
  tag: string;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

type SubtleCrypto = typeof globalThis.crypto.subtle;

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error('pm-v1: WebCrypto (crypto.subtle) is not available');
  return s;
}

const encoder = new TextEncoder();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const GCM_TAG_BITS = RESOURCE_SECRET_SIZES.tag * 8;

/** Refuse anything but the unwrapped vault key (ADR-010 §1). */
function requireVaultKey(key: ClientCryptoKey, usage: 'encrypt' | 'decrypt'): void {
  const k = key as { type?: unknown; algorithm?: { name?: unknown; length?: unknown }; usages?: unknown };
  if (!k || typeof k !== 'object' || k.type !== 'secret' || !Array.isArray(k.usages)) {
    throw new TypeError('pm-v1: vaultKey must be a WebCrypto secret key');
  }
  if (k.usages.includes('wrapKey') || k.usages.includes('unwrapKey')) {
    throw new TypeError(
      'pm-v1: resource secrets use the unwrapped vault key, not the HKDF key (ADR-010 §1)',
    );
  }
  if (k.algorithm?.name !== 'AES-GCM' || k.algorithm.length !== 256 || !k.usages.includes(usage)) {
    throw new TypeError(`pm-v1: vaultKey must be an AES-256-GCM key with usage ${usage}`);
  }
}

/** ASCII AAD bytes for `resourceId` (ADR-010 §4): prefix + canonical lowercase UUID. */
function resourceSecretAad(resourceId: string): Uint8Array<ArrayBuffer> {
  if (typeof resourceId !== 'string' || !UUID_RE.test(resourceId)) {
    throw new TypeError('pm-v1: resourceId must be a 36-character UUID');
  }
  // Every character is ASCII here, so the UTF-8 encoding is the ASCII encoding.
  return encoder.encode(PM_V1_RESOURCE_AAD_PREFIX + resourceId.toLowerCase());
}

function isV1Payload(value: unknown): value is ResourceSecretPayload {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const o = value as Record<string, unknown>;
  return o.v === 1 && typeof o.password === 'string';
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

/** Strict standard padded base64 → bytes; returns null when malformed. */
function fromBase64(text: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof text !== 'string' || !BASE64_RE.test(text)) return null;
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

// ─── Encrypt (ADR-010 §2–§4, §6) ───────────────────────────────────────────

/** Encrypt a resource secret under the unwrapped vault key, bound to `resourceId`.
 *
 * @param vaultKey    the key returned by `unwrapVaultKey` (usages encrypt/decrypt).
 * @param resourceId  the resource UUID chosen by the client (ADR-010 §5).
 * @param payload     `{ v: 1, password, …}`; every other key is kept as-is.
 */
export async function encryptResourceSecret(
  vaultKey: ClientCryptoKey,
  resourceId: string,
  payload: ResourceSecretPayload,
): Promise<ResourceSecretBlob> {
  requireVaultKey(vaultKey, 'encrypt');
  const aad = resourceSecretAad(resourceId);
  if (!isV1Payload(payload)) {
    throw new TypeError('pm-v1: payload must be an object with v = 1 and a string password');
  }

  const plaintext = encoder.encode(JSON.stringify(payload));
  try {
    // Fresh CSPRNG IV on every call, including every re-encryption (§2).
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(RESOURCE_SECRET_SIZES.iv));
    const sealed = new Uint8Array(
      await subtle().encrypt(
        { name: 'AES-GCM', iv, additionalData: aad, tagLength: GCM_TAG_BITS },
        vaultKey,
        plaintext,
      ),
    );
    // WebCrypto returns ciphertext || tag; the stored record keeps them apart (§3).
    const split = sealed.byteLength - RESOURCE_SECRET_SIZES.tag;
    return {
      ciphertext: toBase64(sealed.subarray(0, split)),
      iv: toBase64(iv),
      tag: toBase64(sealed.subarray(split)),
    };
  } finally {
    plaintext.fill(0);
  }
}

// ─── Decrypt (ADR-010 §3, §4, §6, §7) ──────────────────────────────────────

/** Decrypt a resource secret. Throws `Error('decryption failed')` on any failure:
 * malformed blob, wrong key or tag, ciphertext of another resource (AAD), invalid
 * UTF-8/JSON, or a plaintext without `v: 1` and a string `password`. */
export async function decryptResourceSecret(
  vaultKey: ClientCryptoKey,
  resourceId: string,
  blob: ResourceSecretBlob,
): Promise<ResourceSecretPayload> {
  requireVaultKey(vaultKey, 'decrypt');
  const aad = resourceSecretAad(resourceId);

  let plaintext: Uint8Array | undefined;
  try {
    const ciphertext = fromBase64(blob?.ciphertext);
    const iv = fromBase64(blob?.iv);
    const tag = fromBase64(blob?.tag);
    if (
      !ciphertext || ciphertext.byteLength < 1 ||
      !iv || iv.byteLength !== RESOURCE_SECRET_SIZES.iv ||
      !tag || tag.byteLength !== RESOURCE_SECRET_SIZES.tag
    ) {
      throw new Error();
    }
    const sealed = new Uint8Array(ciphertext.byteLength + tag.byteLength);
    sealed.set(ciphertext, 0);
    sealed.set(tag, ciphertext.byteLength);

    plaintext = new Uint8Array(
      await subtle().decrypt(
        { name: 'AES-GCM', iv, additionalData: aad, tagLength: GCM_TAG_BITS },
        vaultKey,
        sealed,
      ),
    );
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
    if (!isV1Payload(parsed)) throw new Error();
    return parsed;
  } catch {
    // One generic error, no cause: nothing tells a tag failure from a bad version (§7).
    throw new Error(RESOURCE_SECRET_DECRYPTION_FAILED);
  } finally {
    plaintext?.fill(0);
  }
}
