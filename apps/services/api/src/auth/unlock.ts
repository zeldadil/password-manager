/** @fileoverview Unlock route — POST /auth/unlock, protocol pm-v1 (BE-OPB-5,
 * t_ee73a91a; normative reference ADR-008 Part A §3.2, §3.3, §6, Part C §8).
 *
 *   request  (A §3.2): { identifier, authProof }  — authProof: 32 bytes, base64
 *   success  (A §3.2): 200 { accessToken, refreshToken, expiresIn, tokenType,
 *                            vaultKeyEncrypted, vaultKeyIv, vaultKeyTag }
 *   failure  (A §3.2): 401 { error: "Invalid credentials" } — ONE body for every
 *                      cause (unknown account, wrong proof, lockout)
 *
 * Server processing, in the order of A §3.2:
 *   1. Look up the user by identifier (lowercased, trimmed; email or username),
 *      with the same predicate as prelogin (prelogin.ts) so both steps resolve
 *      the same account.
 *   2. Account locked out (locked_until > now, §6.2) → generic 401, nothing
 *      compared.
 *   3. candidate = HMAC-SHA256(key = serverSalt, message = authProof). Unknown
 *      account → a per-request random 32-byte serverSalt.
 *   4. timingSafeEqual(candidate, verifierHash). Unknown account → a random
 *      32-byte target, so the comparison always executes and always fails.
 *   5. Mismatch → failed_attempts + 1, lockout at MAX_FAILED_ATTEMPTS for
 *      LOCKOUT_DURATION_MS (§6.1), generic 401.
 *   6. Match → failed_attempts = 0, locked_until = NULL, tokens issued.
 *   A lockout that has expired resets the counter (§6.1) before step 5/6.
 *
 * Steps 1–6 run inside ONE synchronous better-sqlite3 transaction: there is no
 * `await` between reading the counter and writing it back, so concurrent
 * requests cannot interleave and slip extra guesses past the lockout.
 * Since BE-OPB-6 (t_b3c518e5) the steps live in verify-proof.ts, shared with
 * POST /auth/change-password, and the issued tokens carry the user's
 * token_gen (ADR-008 B §5).
 *
 * The wrapped vault key is returned AS STORED. The server never unwraps it and
 * never holds the plaintext vault key; the client unwraps it with its own
 * vaultKey (A §3.2). The server runs no key derivation (C §8): the only
 * primitives are HMAC-SHA256, timingSafeEqual and randomBytes from node:crypto
 * (AR-1). `unlockVaultKey()` and `burnDummyKdf()` are gone from this path:
 * every unlock costs one HMAC, whether the account exists or not (A §3.3).
 *
 * The lockout counter is per account, not per IP, and is not coupled to the
 * prelogin IP limiter (A §6.3).
 *
 * AR-2: authProof is removed from the request body and its decoded bytes are
 * zeroed as soon as the candidate is computed; it is never stored or logged.
 * Nothing in this file writes to the log.
 * AR-3: tests/auth/unlock.test.ts (integration), tests/auth/wrong-password.test.ts
 * (lockout), tests/auth/security.test.ts (security), tests/auth/unlock-body.unit.test.ts.
 */

import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { db } from '../db';
import { sessions, refreshTokens } from '../schema';
import { signAccessToken, generateRefreshToken, hashRefreshToken, getJwtSecret } from './jwt';
import { validateUnlockBody, disallowedUnlockFieldError, type UnlockValidationError } from './unlock-body';
import { INVALID_CREDENTIALS, verifyAuthProofTx } from './verify-proof';
import { stripOnError } from './strip-proofs';
import { purgeEndedSessionRecords } from './session-revoke';
import { config, accessTokenTtlSec } from '../config';

// The verification itself (A §3.2 steps 1–6) lives in verify-proof.ts since
// BE-OPB-6 (t_b3c518e5), shared with POST /auth/change-password (B §1).
export { MAX_FAILED_ATTEMPTS, LOCKOUT_DURATION_MS, INVALID_CREDENTIALS } from './verify-proof';

// ─── Config ────────────────────────────────────────────────────────────────────

// Access-token lifetime = expiresIn = AUTO_LOCK_TIMEOUT_MS in seconds (ADR-008
// C §14, t_05d122b2): accessTokenTtlSec() in config.ts. The expiresIn value
// shown in A §3.2 is the default delay, not a constant.
const REFRESH_TOKEN_TTL_DAYS = 30;

// ─── Types ─────────────────────────────────────────────────────────────────────

export interface UnlockBody {
  identifier: string;
  authProof: string;
}

export interface UnlockResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  tokenType: 'Bearer';
  vaultKeyEncrypted: string;
  vaultKeyIv: string;
  vaultKeyTag: string;
}

// ─── Helpers ───────────────────────────────────────────────────────────────────

/** A 400 that flows through the global error handler like an Ajv failure. */
function badRequest(error: UnlockValidationError): FastifyError {
  const err = new Error('Invalid unlock body') as FastifyError;
  err.statusCode = 400;
  err.code = 'FST_ERR_VALIDATION';
  err.validation = [
    { keyword: 'pm-v1', schemaPath: '', params: {}, instancePath: error.field, message: error.message },
  ];
  return err;
}

function sendInvalidCredentials(reply: FastifyReply) {
  return reply.code(401).send({ error: INVALID_CREDENTIALS });
}

type VerifyOutcome =
  | { ok: false }
  | {
      ok: true;
      userId: string;
      tokenGen: number;
      vaultKeyEncrypted: Buffer;
      vaultKeyIv: Buffer;
      vaultKeyTag: Buffer;
    };

/** A §3.2 steps 1–6 (verify-proof.ts), synchronously, in one transaction.
 * Consumes (zeroes) `authProof`. */
function verifyAuthProof(identifier: string, authProof: Buffer, nowMs: number): VerifyOutcome {
  return db.transaction((tx) => {
    const outcome = verifyAuthProofTx(tx, identifier, authProof, nowMs);
    if (!outcome.ok) return { ok: false } as const;
    const { user } = outcome;
    return {
      ok: true,
      userId: user.id,
      // B §5: tokens carry the generation read in the same transaction.
      tokenGen: user.tokenGen,
      vaultKeyEncrypted: user.vaultKeyEncrypted,
      vaultKeyIv: user.vaultKeyIv,
      vaultKeyTag: user.vaultKeyTag,
    } as const;
  });
}

// ─── Plugin ────────────────────────────────────────────────────────────────────

export function unlockPlugin(server: FastifyInstance): void {
  server.post<{ Body: UnlockBody; Reply: UnlockResponse }>(
    '/auth/unlock',
    {
      // AR-2 (t_85fbdb70): any 400 (preValidation, `required` schema, or the
      // handler's validator, all before the delete below) drops authProof from
      // request.body before the error handler / onResponse run.
      onError: stripOnError(['authProof']),
      // Reject password-shaped / unknown keys BEFORE schema validation, so a
      // legacy { masterPassword, email } body is named in the 400.
      preValidation: async (request) => {
        const body = request.body;
        if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
          const disallowed = disallowedUnlockFieldError(body as unknown as Record<string, unknown>);
          if (disallowed) throw badRequest(disallowed);
        }
      },
      schema: {
        // Only the top-level shape: the fields themselves are checked on the
        // raw JSON by validateUnlockBody (no Ajv coercion / stripping).
        body: { type: 'object', required: ['identifier', 'authProof'] },
        response: {
          // Fastify serializes ONLY these properties, in this order.
          200: {
            type: 'object',
            required: [
              'accessToken',
              'refreshToken',
              'expiresIn',
              'tokenType',
              'vaultKeyEncrypted',
              'vaultKeyIv',
              'vaultKeyTag',
            ],
            properties: {
              accessToken: { type: 'string' },
              refreshToken: { type: 'string' },
              expiresIn: { type: 'integer' },
              tokenType: { type: 'string', enum: ['Bearer'] },
              vaultKeyEncrypted: { type: 'string' },
              vaultKeyIv: { type: 'string' },
              vaultKeyTag: { type: 'string' },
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
    async (request: FastifyRequest<{ Body: UnlockBody }>, reply: FastifyReply) => {
      const result = validateUnlockBody(request.body);
      if (!result.ok) throw badRequest(result.error);
      const { identifier, authProof } = result.value;
      // AR-2: nothing later in the request lifecycle sees the wire copy.
      delete (request.body as Partial<UnlockBody>).authProof;

      const outcome = verifyAuthProof(identifier, authProof, Date.now());
      if (!outcome.ok) return sendInvalidCredentials(reply);

      // ── Issue tokens ──────────────────────────────────────────────────
      const { userId, tokenGen } = outcome;
      const now = new Date();
      const sessionId = randomUUID();
      // One value for the token's exp and the expiresIn the client counts on.
      const ttlSec = accessTokenTtlSec();
      const accessToken = signAccessToken(userId, getJwtSecret(), ttlSec, sessionId, tokenGen);
      const rawRefreshToken: string = generateRefreshToken(tokenGen);
      const refreshTokenHash = hashRefreshToken(rawRefreshToken);
      const expiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_DAYS * 86400000);

      db.transaction((tx) => {
        // ADR-008 C §13: drop the replaced-token records of ended sessions.
        purgeEndedSessionRecords(tx, now, config.autoLockTimeoutMs);
        tx.insert(sessions)
          .values({
            id: sessionId,
            userId,
            refreshTokenHash,
            expiresAt,
            lastUsedAt: now,
            createdAt: now,
            updatedAt: now,
          })
          .run();
        tx.insert(refreshTokens)
          .values({
            id: randomUUID(),
            userId,
            sessionId,
            tokenHash: refreshTokenHash,
            issuedAt: now,
            expiresAt,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      });

      const b64 = (bytes: Buffer) => bytes.toString('base64');
      return reply.code(200).send({
        accessToken,
        refreshToken: rawRefreshToken,
        expiresIn: ttlSec,
        tokenType: 'Bearer',
        // Wrapped vault key, as stored — the client unwraps it (A §3.2).
        vaultKeyEncrypted: b64(outcome.vaultKeyEncrypted),
        vaultKeyIv: b64(outcome.vaultKeyIv),
        vaultKeyTag: b64(outcome.vaultKeyTag),
      });
    },
  );
}
