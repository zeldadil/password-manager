/** @fileoverview pm-v1 unlock body validation (BE-OPB-5, t_ee73a91a).
 *
 * Pure, I/O-free validation of the `POST /auth/unlock` body defined by
 * ADR-008 Part A §3.2 (Part C changes nothing in it):
 *
 *   { "identifier": "user@example.test", "authProof": "<base64, 32 bytes>" }
 *
 * Same reasons as register-body.ts for checking the raw JSON here rather than
 * in the Fastify schema: the default Ajv coerces types and silently strips
 * unknown keys, so a legacy `{ masterPassword, email }` body would not be
 * rejected by name. A §1.4 fixes the wire format to standard padded base64,
 * decoded strictly (`decodeStrictBase64`).
 *
 * A malformed body gets a 400 that depends only on the request, never on
 * whether an account exists (same rule as prelogin). Error messages name the
 * field and the rule, never a received value (AR-2).
 */

import { decodeStrictBase64, FORBIDDEN_REGISTER_FIELDS } from './register-body';
import { MAX_IDENTIFIER_LENGTH, normalizeIdentifier } from './prelogin';

/** authProof size, ADR-008 A §1.3 / §3.2. */
export const UNLOCK_AUTH_PROOF_BYTES = 32;

/** Every key A §3.2 allows at the top level. Anything else is rejected. */
export const ALLOWED_UNLOCK_FIELDS: readonly string[] = ['identifier', 'authProof'];

/** Legacy / password-shaped keys, rejected by name (the pm-v1 unlock carries
 * no password, A §3.2). The legacy `email` / `username` selectors fall under
 * "not an allowed field": the pm-v1 body names the account by `identifier`. */
export const FORBIDDEN_UNLOCK_FIELDS: readonly string[] = [...FORBIDDEN_REGISTER_FIELDS];

export interface UnlockInput {
  /** Lowercased and trimmed (A §3.2 step 1, same as prelogin). */
  identifier: string;
  /** 32 decoded bytes. The caller zeroes it after use. */
  authProof: Buffer;
}

export interface UnlockValidationError {
  field: string;
  message: string;
}

export type UnlockValidationResult =
  | { ok: true; value: UnlockInput }
  | { ok: false; error: UnlockValidationError };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** First top-level key that A §3.2 does not allow, forbidden keys first. */
export function disallowedUnlockFieldError(body: Record<string, unknown>): UnlockValidationError | null {
  for (const key of FORBIDDEN_UNLOCK_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, key)) {
      return { field: `/${key}`, message: 'password fields are not accepted (pm-v1)' };
    }
  }
  for (const key of Object.keys(body)) {
    if (!ALLOWED_UNLOCK_FIELDS.includes(key)) {
      return { field: `/${key}`, message: 'is not an allowed field' };
    }
  }
  return null;
}

/** Validate and decode a raw `POST /auth/unlock` body (ADR-008 A §3.2). */
export function validateUnlockBody(raw: unknown): UnlockValidationResult {
  const fail = (field: string, message: string): UnlockValidationResult => ({
    ok: false,
    error: { field, message },
  });

  if (!isPlainObject(raw)) return fail(':global', 'body must be a JSON object');

  const disallowed = disallowedUnlockFieldError(raw);
  if (disallowed) return { ok: false, error: disallowed };

  if (typeof raw.identifier !== 'string') return fail('/identifier', 'must be a string');
  const identifier = normalizeIdentifier(raw.identifier);
  if (identifier.length === 0 || identifier.length > MAX_IDENTIFIER_LENGTH) {
    return fail('/identifier', `must be 1 to ${MAX_IDENTIFIER_LENGTH} characters`);
  }

  const authProof = decodeStrictBase64(raw.authProof);
  if (!authProof) return fail('/authProof', 'must be standard padded base64');
  if (authProof.length !== UNLOCK_AUTH_PROOF_BYTES) {
    authProof.fill(0);
    return fail('/authProof', `must decode to exactly ${UNLOCK_AUTH_PROOF_BYTES} bytes`);
  }

  return { ok: true, value: { identifier, authProof } };
}
