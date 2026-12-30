/** @fileoverview Change-password route — POST /auth/change-password, protocol
 * pm-v1 (BE-OPB-6, t_b3c518e5; normative reference ADR-008 Part B §1–§6,
 * Part C §5, §6, §9).
 *
 *   request  (C §6): { identifier, oldAuthProof, newVerifierSecret, newAuthProof,
 *                      newVaultKeyEncrypted, newVaultKeyIv, newVaultKeyTag }
 *   success  (B §6): 200 { id, email, username, kdfParams }
 *   failure  (B §1): 401 { error: "Invalid credentials" } — the unlock body, for
 *                    every cause (unknown account, wrong proof, lockout)
 *
 * ONE request (C §6), ONE synchronous better-sqlite3 transaction:
 *   1. `oldAuthProof` is verified exactly as unlock verifies `authProof`
 *      (verify-proof.ts — same HMAC-SHA256 + timingSafeEqual, same lockout
 *      counter, same generic 401; B §1, A §3.2, §6). A failure commits only the
 *      failure counter, as at unlock.
 *   2. On match, in the SAME transaction, one UPDATE of the user row (B §4):
 *        verifier_secret     ← newVerifierSecret       (client CSPRNG, B §3)
 *        server_salt         ← 32 fresh CSPRNG bytes   (server, B §3)
 *        verifier_hash       ← HMAC-SHA256(server_salt, newAuthProof) (B §3)
 *        vault_key_encrypted / vault_key_iv / vault_key_tag ← the re-wrapped
 *                              vault key, stored as received (B §2)
 *        failed_attempts = 0, locked_until = NULL (B §4)
 *        token_gen = token_gen + 1                      (B §5, C §9)
 *      `salt` and `kdf_params` are not touched (B §2).
 *   Verification and update share one transaction, so there is no window in
 *   which both the old and the new verifier are valid, or neither (B §4), and
 *   two concurrent changes with the same old proof cannot both succeed. Any
 *   error inside the transaction rolls ALL of it back, including the counter
 *   reset of step 1.
 *
 * Revocation (B §5): every access JWT and refresh token carries the token_gen
 * of its issuance (jwt.ts); incrementing it here invalidates every token issued
 * before the change, immediately. The client unlocks again with the new
 * password: this route returns no token.
 *
 * The server derives nothing (C §8): only HMAC-SHA256, timingSafeEqual and
 * randomBytes from node:crypto (AR-1). It never unwraps the vault key.
 *
 * AR-2: `oldAuthProof` and `newAuthProof` are deleted from the request body as
 * soon as they are decoded, and their bytes are zeroed once used (on every
 * path, including errors). `newAuthProof` is never stored: only its HMAC under
 * the new server salt is (B §3). Nothing in this file writes to the log.
 * AR-3: tests/auth/change-password.test.ts (integration),
 * tests/auth/change-password-security.test.ts (security),
 * tests/auth/token-gen.test.ts (revocation), tests/auth/change-password-body.unit.test.ts.
 */

import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHmac, randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { KDF_PARAMS } from '@password-manager/crypto';
import { db } from '../db';
import { users } from '../schema';
import { SERVER_SALT_BYTES } from './register';
import { INVALID_CREDENTIALS, verifyAuthProofTx } from './verify-proof';
import { stripOnError } from './strip-proofs';
import {
  disallowedChangePasswordFieldError,
  validateChangePasswordBody,
  ALLOWED_CHANGE_PASSWORD_FIELDS,
  type ChangePasswordValidationError,
} from './change-password-body';

// ─── Types ─────────────────────────────────────────────────────────────────────

export interface ChangePasswordBody {
  identifier: string;
  oldAuthProof: string;
  newVerifierSecret: string;
  newAuthProof: string;
  newVaultKeyEncrypted: string;
  newVaultKeyIv: string;
  newVaultKeyTag: string;
}

export interface ChangePasswordResponse {
  id: string;
  email: string;
  username: string;
  kdfParams: typeof KDF_PARAMS;
}

// ─── Helpers ───────────────────────────────────────────────────────────────────

/** A 400 that flows through the global error handler like an Ajv failure. */
function badRequest(error: ChangePasswordValidationError): FastifyError {
  const err = new Error('Invalid change-password body') as FastifyError;
  err.statusCode = 400;
  err.code = 'FST_ERR_VALIDATION';
  err.validation = [
    { keyword: 'pm-v1', schemaPath: '', params: {}, instancePath: error.field, message: error.message },
  ];
  return err;
}

const kdfParamsSchema = {
  type: 'object',
  required: ['algorithm', 'memory', 'iterations', 'parallelism', 'hashLength'],
  properties: {
    algorithm: { type: 'string' },
    memory: { type: 'integer' },
    iterations: { type: 'integer' },
    parallelism: { type: 'integer' },
    hashLength: { type: 'integer' },
  },
  additionalProperties: false,
} as const;

type ChangeOutcome = { ok: false } | { ok: true; id: string; email: string; username: string };

/**
 * B §1 + §4 + §5 in one synchronous transaction. Consumes (zeroes) both
 * proofs, whatever the outcome.
 */
function changePassword(
  input: ReturnType<typeof validateChangePasswordBody> & { ok: true },
  nowMs: number,
): ChangeOutcome {
  const { identifier, oldAuthProof, newAuthProof, replacement } = input.value;
  try {
    return db.transaction((tx) => {
      // 1. Old proof, exactly as unlock (zeroes oldAuthProof).
      const outcome = verifyAuthProofTx(tx, identifier, oldAuthProof, nowMs);
      if (!outcome.ok) return { ok: false } as const;
      const { user } = outcome;

      // 2. New verifier (B §3): fresh server salt, HMAC of the new proof.
      const serverSalt = randomBytes(SERVER_SALT_BYTES);
      const verifierHash = createHmac('sha256', serverSalt).update(newAuthProof).digest();
      newAuthProof.fill(0);

      // 3. Atomic replacement (B §4) + revocation counter (B §5): one UPDATE.
      const result = tx
        .update(users)
        .set({
          ...replacement,
          serverSalt,
          verifierHash,
          failedAttempts: 0,
          lockedUntil: null,
          tokenGen: sql`${users.tokenGen} + 1`,
          updatedAt: new Date(nowMs),
        })
        .where(eq(users.id, user.id))
        .run();
      if (result.changes !== 1) throw new Error('change-password: user row not updated');

      return { ok: true, id: user.id, email: user.email, username: user.username } as const;
    });
  } finally {
    oldAuthProof.fill(0);
    newAuthProof.fill(0);
  }
}

// ─── Plugin ────────────────────────────────────────────────────────────────────

export function changePasswordPlugin(server: FastifyInstance): void {
  server.post<{ Body: ChangePasswordBody; Reply: ChangePasswordResponse }>(
    '/auth/change-password',
    {
      // AR-2 (t_85fbdb70): a 400 raised before the handler's own delete (the
      // preValidation hook below, the `required` schema) must not leave the
      // proofs on request.body for the error handler / onResponse.
      onError: stripOnError(['oldAuthProof', 'newAuthProof']),
      // Reject password-shaped / unknown keys BEFORE schema validation, so a
      // body carrying a master password is named in the 400.
      preValidation: async (request) => {
        const body = request.body;
        if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
          const disallowed = disallowedChangePasswordFieldError(body as unknown as Record<string, unknown>);
          if (disallowed) throw badRequest(disallowed);
        }
      },
      schema: {
        // Only the top-level shape: the fields are checked on the raw JSON by
        // validateChangePasswordBody (no Ajv coercion / stripping).
        body: { type: 'object', required: [...ALLOWED_CHANGE_PASSWORD_FIELDS] },
        response: {
          // Fastify serializes ONLY these properties (B §6).
          200: {
            type: 'object',
            required: ['id', 'email', 'username', 'kdfParams'],
            properties: {
              id: { type: 'string' },
              email: { type: 'string' },
              username: { type: 'string' },
              kdfParams: kdfParamsSchema,
            },
            additionalProperties: false,
          },
          401: {
            description: 'Unauthorized — one body for every failure cause',
            type: 'object',
            required: ['error'],
            properties: { error: { type: 'string' } },
            additionalProperties: false,
          },
        },
      },
    },
    async (request: FastifyRequest<{ Body: ChangePasswordBody }>, reply: FastifyReply) => {
      const result = validateChangePasswordBody(request.body);
      // AR-2: nothing later in the request lifecycle sees the wire copies of
      // the proofs. This covers the handler's paths (200, 401, handler-raised
      // 400); a 400 raised before the handler runs is covered by the onError
      // hook above.
      const body = request.body as Partial<ChangePasswordBody>;
      delete body.oldAuthProof;
      delete body.newAuthProof;
      if (!result.ok) throw badRequest(result.error);

      const outcome = changePassword(result, Date.now());
      if (!outcome.ok) return reply.code(401).send({ error: INVALID_CREDENTIALS });

      const { id, email, username } = outcome;
      return reply.code(200).send({ id, email, username, kdfParams: { ...KDF_PARAMS } });
    },
  );
}
