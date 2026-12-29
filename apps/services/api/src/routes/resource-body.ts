/** @fileoverview Raw-body checks for POST/PATCH /api/v1/resources (BE-RES-2, t_7d75c413).
 *
 * Normative reference: architecture/adr/ADR-010-resource-secret-format.md
 *   §5  POST requires a client-generated `id` (UUID v4, canonical lowercase).
 *   §9  `secretIv` = 12 bytes, `secretTag` = 16 bytes, `secretCiphertext` >= 1
 *       byte, all after STRICT base64 decoding, on POST and PATCH.
 *
 * Why these checks run on the raw JSON and not only in the Fastify schema:
 * Fastify's default Ajv uses `coerceTypes: 'array'`, which turns `123` into
 * `"123"` and a one-element array `["…"]` into its single string. A coerced
 * value could then pass a pattern or base64 check it never satisfied on the
 * wire. These functions see the body exactly as the client sent it, and the
 * route calls them from a `preValidation` hook (before Ajv runs).
 *
 * Pure and I/O-free. Error messages name the field and the rule only — never
 * a received value — because they reach the client and the server log (AR-2).
 */

import { decodeStrictBase64 } from '../auth/register-body';

/** Canonical lowercase UUID v4: version nibble 4, RFC 4122 variant (8, 9, a, b).
 * Uppercase is rejected: ADR-010 §4 puts the id, as sent, into the AAD of the
 * secret, so the server must store exactly the form the client encrypted with. */
export const UUID_V4_CANONICAL = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Decoded byte sizes, ADR-010 §9 (AES-256-GCM: 96-bit IV, 128-bit tag). */
export const RESOURCE_SECRET_SIZES = Object.freeze({
  secretIv: 12,
  secretTag: 16,
  /** Minimum only; the global body-size limit bounds the maximum. */
  secretCiphertextMin: 1,
} as const);

export type SecretField = 'secretCiphertext' | 'secretIv' | 'secretTag';

const SECRET_FIELDS: readonly SecretField[] = ['secretCiphertext', 'secretIv', 'secretTag'];

export interface ResourceBodyError {
  /** JSON-pointer-style field, e.g. `/id`, `/secretIv`. */
  field: string;
  /** Rule that failed. Never contains a received value. */
  message: string;
}

export type DecodedSecretFields = Partial<Record<SecretField, Buffer>>;

export type SecretFieldsResult =
  | { ok: true; value: DecodedSecretFields }
  | { ok: false; error: ResourceBodyError };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function has(body: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key);
}

/** ADR-010 §5: `id` is required and must be a canonical lowercase UUID v4. */
export function resourceIdError(body: unknown): ResourceBodyError | null {
  if (!isPlainObject(body)) return { field: ':global', message: 'body must be a JSON object' };
  if (!has(body, 'id') || body.id === undefined || body.id === null) {
    return { field: '/id', message: 'is required (client-generated UUID v4)' };
  }
  if (typeof body.id !== 'string' || !UUID_V4_CANONICAL.test(body.id)) {
    return { field: '/id', message: 'must be a canonical lowercase UUID v4' };
  }
  return null;
}

/** Strict-decode one secret field and check its decoded size (ADR-010 §9). */
function secretFieldError(field: SecretField, bytes: Buffer): ResourceBodyError | null {
  if (field === 'secretCiphertext') {
    return bytes.length >= RESOURCE_SECRET_SIZES.secretCiphertextMin
      ? null
      : { field: '/secretCiphertext', message: 'must decode to at least 1 byte' };
  }
  const want = RESOURCE_SECRET_SIZES[field];
  return bytes.length === want ? null : { field: `/${field}`, message: `must decode to exactly ${want} bytes` };
}

/**
 * Validate and decode the secret fields of a raw resource body (ADR-010 §9).
 *
 * `mode: 'create'` — all three fields are required (POST).
 * `mode: 'update'` — only the fields present are checked (PATCH); an explicit
 * `null` is rejected, because the three columns are NOT NULL.
 */
export function validateSecretFields(body: unknown, mode: 'create' | 'update'): SecretFieldsResult {
  if (!isPlainObject(body)) return { ok: false, error: { field: ':global', message: 'body must be a JSON object' } };
  const value: DecodedSecretFields = {};
  for (const field of SECRET_FIELDS) {
    if (!has(body, field) || body[field] === undefined) {
      if (mode === 'create') return { ok: false, error: { field: `/${field}`, message: 'is required' } };
      continue;
    }
    const bytes = decodeStrictBase64(body[field]);
    if (!bytes) return { ok: false, error: { field: `/${field}`, message: 'must be standard padded base64' } };
    const sizeError = secretFieldError(field, bytes);
    if (sizeError) return { ok: false, error: sizeError };
    value[field] = bytes;
  }
  return { ok: true, value };
}
