/** @fileoverview pm-v1 registration body validation (BE-OPB-3, t_d3d7ac3d).
 *
 * Pure, I/O-free validation of the `POST /auth/register` body defined by
 * ADR-008 Part A §2.1, as clarified by Part C §12 (identifier hygiene, t_f1a078ba):
 * email and username are trimmed and lowercased before validation and storage,
 * a username must not contain '@', an email is at most 254 characters.
 *
 * Why the checks live here and not only in the Fastify JSON schema:
 *   - Fastify's default Ajv runs with `coerceTypes` and `removeAdditional`. A
 *     declared `type: 'integer'` would turn `"65536"` into `65536`, and an
 *     `additionalProperties: false` would silently DROP a legacy `password`
 *     field instead of rejecting it. A §2.1 requires `kdfParams` to deep-equal
 *     `KDF_PARAMS` and the body to carry no password field, so both checks are
 *     done here, on the raw parsed JSON, with no coercion.
 *   - `Buffer.from(s, 'base64')` is lenient (skips invalid characters, accepts
 *     missing padding and the URL-safe alphabet). A §1.4 fixes the wire format
 *     to standard base64 with padding, so decoding is strict and canonical.
 *
 * Error messages name the field and the rule only — never a received value —
 * because they reach the client and the (redacted) server log (AR-2).
 */

import { KDF_PARAMS } from '@password-manager/crypto';

/** Exact decoded byte sizes, ADR-008 A §2.1. */
export const REGISTER_SIZES = Object.freeze({
  salt: 16,
  verifierSecret: 32,
  authProof: 32,
  /** A §2.1 states no size for the wrapped vault key. 32 bytes is the size the
   * merged pm-v1 client requires when it unwraps it (`unwrapVaultKey` checks
   * `PM_V1_SIZES.vaultKey`, packages/crypto/src/client-derivation.ts): a 32-byte
   * vault key under AES-256-GCM yields 32 ciphertext bytes + the separate 16-byte
   * tag. Accepting any other length would create an account that can never be
   * unlocked. Flagged for architect on t_d3d7ac3d. */
  vaultKeyEncrypted: 32,
  vaultKeyIv: 12,
  vaultKeyTag: 16,
} as const);

type BinaryField = keyof typeof REGISTER_SIZES;

const BINARY_FIELDS: readonly BinaryField[] = [
  'salt',
  'verifierSecret',
  'authProof',
  'vaultKeyEncrypted',
  'vaultKeyIv',
  'vaultKeyTag',
];

/** Every key A §2.1 allows at the top level. Anything else is rejected. */
export const ALLOWED_REGISTER_FIELDS: readonly string[] = [
  'email',
  'username',
  'kdfParams',
  ...BINARY_FIELDS,
];

/** Legacy / password-shaped keys. Rejected explicitly (A §2.1: "The master
 * password never appears in it"), so the error points at the offending field
 * even when the rest of the body is valid. */
export const FORBIDDEN_REGISTER_FIELDS: readonly string[] = [
  'password',
  'masterPassword',
];

/** Validated, decoded registration input. */
export interface RegisterInput {
  email: string;
  username: string;
  salt: Buffer;
  verifierSecret: Buffer;
  authProof: Buffer;
  vaultKeyEncrypted: Buffer;
  vaultKeyIv: Buffer;
  vaultKeyTag: Buffer;
}

export interface RegisterValidationError {
  /** JSON-pointer-style field, e.g. `/salt`, `/kdfParams/memory`. */
  field: string;
  /** Rule that failed. Never contains a received value. */
  message: string;
}

export type RegisterValidationResult =
  | { ok: true; value: RegisterInput }
  | { ok: false; error: RegisterValidationError };

// Standard alphabet, padding mandatory, length a multiple of 4 (A §1.4).
const STRICT_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

// Deliberately simple shape check (one "@", no whitespace, a dot in the
// domain). Replaces the Ajv `format: 'email'` of the legacy route schema, which
// is no longer used for body validation (see the file header).
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** ADR-008 C §12: longest accepted email (RFC 5321 path limit). */
export const MAX_EMAIL_LENGTH = 254;

/** ADR-008 C §12: email and username are trimmed, then stored in lowercase —
 * the same transformation A §3.1.1 applies to the lookup `identifier`
 * (`normalizeIdentifier` in prelogin.ts), so a lookup finds what was stored. */
export function normalizeRegisterIdentity(value: string): string {
  return value.trim().toLowerCase();
}

/** Strict base64 → Buffer, or null if the input is not canonical base64. */
export function decodeStrictBase64(value: unknown): Buffer | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  if (!STRICT_BASE64.test(value)) return null;
  const decoded = Buffer.from(value, 'base64');
  // Canonical round-trip: rejects non-zero trailing bits in the last quantum.
  if (decoded.toString('base64') !== value) return null;
  return decoded;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** `kdfParams` must deep-equal `KDF_PARAMS`: same key set, same primitive
 * values, same types (no `"65536"`), no extra key (A §2.1). */
export function kdfParamsError(kdfParams: unknown): RegisterValidationError | null {
  if (!isPlainObject(kdfParams)) {
    return { field: '/kdfParams', message: 'must be an object equal to KDF_PARAMS' };
  }
  const expected = KDF_PARAMS as Record<string, unknown>;
  for (const key of Object.keys(kdfParams)) {
    if (!Object.prototype.hasOwnProperty.call(expected, key)) {
      return { field: `/kdfParams/${key}`, message: 'is not a KDF_PARAMS field' };
    }
  }
  for (const [key, want] of Object.entries(expected)) {
    if (!Object.prototype.hasOwnProperty.call(kdfParams, key)) {
      return { field: `/kdfParams/${key}`, message: 'is required and must equal KDF_PARAMS' };
    }
    if (kdfParams[key] !== want) {
      return { field: `/kdfParams/${key}`, message: 'must equal KDF_PARAMS' };
    }
  }
  return null;
}

/** First top-level key that A §2.1 does not allow, forbidden keys first. */
export function disallowedFieldError(body: Record<string, unknown>): RegisterValidationError | null {
  for (const key of FORBIDDEN_REGISTER_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      return { field: `/${key}`, message: 'password fields are not accepted (pm-v1)' };
    }
  }
  for (const key of Object.keys(body)) {
    if (!ALLOWED_REGISTER_FIELDS.includes(key)) {
      return { field: `/${key}`, message: 'is not an allowed field' };
    }
  }
  return null;
}

/** Validate and decode a raw `POST /auth/register` body (ADR-008 A §2.1). */
export function validateRegisterBody(raw: unknown): RegisterValidationResult {
  const fail = (field: string, message: string): RegisterValidationResult => ({
    ok: false,
    error: { field, message },
  });

  if (!isPlainObject(raw)) return fail(':global', 'body must be a JSON object');

  const disallowed = disallowedFieldError(raw);
  if (disallowed) return { ok: false, error: disallowed };

  // C §12: trimmed before validation and storage, and stored in lowercase. The
  // rules run on the exact string that will be stored, so a length check can
  // never pass on one form and store another.
  if (typeof raw.email !== 'string') return fail('/email', 'must be an email address');
  const email = normalizeRegisterIdentity(raw.email);
  if (email.length > MAX_EMAIL_LENGTH) {
    return fail('/email', `must be at most ${MAX_EMAIL_LENGTH} characters`);
  }
  if (!EMAIL_SHAPE.test(email)) return fail('/email', 'must be an email address');

  if (typeof raw.username !== 'string') {
    return fail('/username', 'must be a string of 3 to 32 characters');
  }
  const username = normalizeRegisterIdentity(raw.username);
  if (username.length < 3 || username.length > 32) {
    return fail('/username', 'must be a string of 3 to 32 characters');
  }
  // C §12: A §3.2 resolves one `identifier` against both columns, so the two
  // namespaces must not overlap — a username never contains '@'.
  if (username.includes('@')) return fail('/username', "must not contain '@'");

  const kdfError = kdfParamsError(raw.kdfParams);
  if (kdfError) return { ok: false, error: kdfError };

  const decoded = {} as Record<BinaryField, Buffer>;
  for (const field of BINARY_FIELDS) {
    const bytes = decodeStrictBase64(raw[field]);
    if (!bytes) return fail(`/${field}`, 'must be standard padded base64');
    if (bytes.length !== REGISTER_SIZES[field]) {
      return fail(`/${field}`, `must decode to exactly ${REGISTER_SIZES[field]} bytes`);
    }
    decoded[field] = bytes;
  }

  return {
    ok: true,
    value: { email, username, ...decoded },
  };
}
