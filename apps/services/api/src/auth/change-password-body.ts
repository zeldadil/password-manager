/** @fileoverview pm-v1 change-password body validation (BE-OPB-6, t_b3c518e5).
 *
 * Pure, I/O-free validation of the `POST /auth/change-password` body. ADR-008
 * Part C §6 makes the password change ONE request whose body carries exactly:
 *
 *   {
 *     "identifier":           "user@example.test",
 *     "oldAuthProof":         "<base64, 32 bytes>",   // B §1, from the OLD password
 *     "newVerifierSecret":    "<base64, 32 bytes>",   // B §3, client CSPRNG
 *     "newAuthProof":         "<base64, 32 bytes>",   // B §3, from the NEW password
 *     "newVaultKeyEncrypted": "<base64, 32 bytes>",   // B §2, re-wrapped vault key
 *     "newVaultKeyIv":        "<base64, 12 bytes>",
 *     "newVaultKeyTag":       "<base64, 16 bytes>"
 *   }
 *
 * Sizes are the registration sizes of the same values (A §2.1, register-body.ts
 * REGISTER_SIZES): the new record must be exactly as unlockable as a freshly
 * registered one. Same reasons as register-body.ts for checking the raw JSON
 * here (no Ajv coercion / silent stripping) and for strict padded base64 (A §1.4).
 *
 * A malformed body gets a 400 that depends only on the request, never on
 * whether an account exists. Error messages name the field and the rule, never
 * a received value (AR-2).
 */

import { decodeStrictBase64, FORBIDDEN_REGISTER_FIELDS, REGISTER_SIZES } from './register-body';
import { MAX_IDENTIFIER_LENGTH, normalizeIdentifier } from './prelogin';

/** Exact decoded byte sizes of the binary fields (C §6 field list, A §2.1 sizes). */
const { authProof: PROOF_BYTES, verifierSecret: VS_BYTES } = REGISTER_SIZES;
export const CHANGE_PASSWORD_SIZES = Object.freeze({
  oldAuthProof: PROOF_BYTES,
  newVerifierSecret: VS_BYTES,
  newAuthProof: PROOF_BYTES,
  newVaultKeyEncrypted: REGISTER_SIZES.vaultKeyEncrypted,
  newVaultKeyIv: REGISTER_SIZES.vaultKeyIv,
  newVaultKeyTag: REGISTER_SIZES.vaultKeyTag,
} as const);

type BinaryField = keyof typeof CHANGE_PASSWORD_SIZES;

const BINARY_FIELDS: readonly BinaryField[] = [
  'oldAuthProof',
  'newVerifierSecret',
  'newAuthProof',
  'newVaultKeyEncrypted',
  'newVaultKeyIv',
  'newVaultKeyTag',
];

/** Every key C §6 allows at the top level. Anything else is rejected. */
export const ALLOWED_CHANGE_PASSWORD_FIELDS: readonly string[] = ['identifier', ...BINARY_FIELDS];

/** Password-shaped keys, rejected by name: the server never receives a master
 * password, old or new (B §1, B §6). */
export const FORBIDDEN_CHANGE_PASSWORD_FIELDS: readonly string[] = [
  ...FORBIDDEN_REGISTER_FIELDS,
  'oldPassword',
  'newPassword',
  'oldMasterPassword',
  'newMasterPassword',
];

/** Validated, decoded change-password input. The caller zeroes the proofs. */
export interface ChangePasswordInput {
  /** Lowercased and trimmed (same rule as unlock / prelogin). */
  identifier: string;
  oldAuthProof: Buffer;
  newAuthProof: Buffer;
  /** The replacement values for the `users` columns of the same name (B §4). */
  replacement: {
    verifierSecret: Buffer;
    vaultKeyEncrypted: Buffer;
    vaultKeyIv: Buffer;
    vaultKeyTag: Buffer;
  };
}

export interface ChangePasswordValidationError {
  field: string;
  message: string;
}

export type ChangePasswordValidationResult =
  | { ok: true; value: ChangePasswordInput }
  | { ok: false; error: ChangePasswordValidationError };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** First top-level key that C §6 does not allow, forbidden keys first. */
export function disallowedChangePasswordFieldError(
  body: Record<string, unknown>,
): ChangePasswordValidationError | null {
  for (const key of FORBIDDEN_CHANGE_PASSWORD_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      return { field: `/${key}`, message: 'password fields are not accepted (pm-v1)' };
    }
  }
  for (const key of Object.keys(body)) {
    if (!ALLOWED_CHANGE_PASSWORD_FIELDS.includes(key)) {
      return { field: `/${key}`, message: 'is not an allowed field' };
    }
  }
  return null;
}

/** Validate and decode a raw `POST /auth/change-password` body (ADR-008 C §6). */
export function validateChangePasswordBody(raw: unknown): ChangePasswordValidationResult {
  const fail = (field: string, message: string): ChangePasswordValidationResult => ({
    ok: false,
    error: { field, message },
  });

  if (!isPlainObject(raw)) return fail(':global', 'body must be a JSON object');

  const disallowed = disallowedChangePasswordFieldError(raw);
  if (disallowed) return { ok: false, error: disallowed };

  if (typeof raw.identifier !== 'string') return fail('/identifier', 'must be a string');
  const identifier = normalizeIdentifier(raw.identifier);
  if (identifier.length === 0 || identifier.length > MAX_IDENTIFIER_LENGTH) {
    return fail('/identifier', `must be 1 to ${MAX_IDENTIFIER_LENGTH} characters`);
  }

  const decoded = {} as Record<BinaryField, Buffer>;
  const wipe = () => {
    for (const bytes of Object.values(decoded)) bytes.fill(0);
  };
  for (const field of BINARY_FIELDS) {
    const bytes = decodeStrictBase64(raw[field]);
    if (!bytes) {
      wipe();
      return fail(`/${field}`, 'must be standard padded base64');
    }
    if (bytes.length !== CHANGE_PASSWORD_SIZES[field]) {
      bytes.fill(0);
      wipe();
      return fail(`/${field}`, `must decode to exactly ${CHANGE_PASSWORD_SIZES[field]} bytes`);
    }
    decoded[field] = bytes;
  }

  const { oldAuthProof, newAuthProof, newVerifierSecret: verifierSecret } = decoded;
  return {
    ok: true,
    value: {
      identifier,
      oldAuthProof,
      newAuthProof,
      replacement: {
        verifierSecret,
        vaultKeyEncrypted: decoded.newVaultKeyEncrypted,
        vaultKeyIv: decoded.newVaultKeyIv,
        vaultKeyTag: decoded.newVaultKeyTag,
      },
    },
  };
}
