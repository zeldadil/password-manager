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
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { users, sessions, refreshTokens } from '../schema';
import { signAccessToken, generateRefreshToken, hashRefreshToken, getJwtSecret } from './jwt';
import { identifierMatch, pickIdentifiedUser } from './prelogin';
import { SERVER_SALT_BYTES } from './register';
import { validateUnlockBody, disallowedUnlockFieldError, type UnlockValidationError } from './unlock-body';

// ─── Config ────────────────────────────────────────────────────────────────────

export const ACCESS_TOKEN_TTL_SEC = 15 * 60; // 15 minutes (A §3.2 expiresIn: 900)
const REFRESH_TOKEN_TTL_DAYS = 30;

/** A §6.1 — carried over unchanged from the legacy route. */
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes

/** verifierHash size (HMAC-SHA256 output, A §4.2). */
const VERIFIER_HASH_BYTES = 32;

/** A §3.2 — the single failure body, for every cause. */
export const INVALID_CREDENTIALS = 'Invalid credentials';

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
      vaultKeyEncrypted: Buffer;
      vaultKeyIv: Buffer;
      vaultKeyTag: Buffer;
    };

/** A §3.2 steps 1–6, synchronously, in one transaction. Consumes (zeroes)
 * `authProof`. */
function verifyAuthProof(identifier: string, authProof: Buffer, nowMs: number): VerifyOutcome {
  return db.transaction((tx) => {
    // 1. Lookup.
    const rows = tx.select().from(users).where(identifierMatch(identifier)).limit(2).all();
    const user = pickIdentifiedUser(rows, identifier);

    // 2. Lockout: generic 401 without comparing anything (§6.2).
    const lockedUntilMs = user?.lockedUntil ? user.lockedUntil.getTime() : 0;
    if (user && lockedUntilMs > nowMs) {
      authProof.fill(0);
      return { ok: false } as const;
    }

    // 3. candidate = HMAC-SHA256(serverSalt, authProof); random salt for an
    //    unknown account, so the work has the same shape.
    const serverSalt = user ? user.serverSalt : randomBytes(SERVER_SALT_BYTES);
    const candidate = createHmac('sha256', serverSalt).update(authProof).digest();
    authProof.fill(0);

    // 4. Constant-time comparison; random target for an unknown account, so
    //    it always executes and always fails. A stored hash of the wrong size
    //    (impossible through register) counts as a mismatch, never a throw.
    const target = user ? user.verifierHash : randomBytes(VERIFIER_HASH_BYTES);
    const equal = target.length === candidate.length && timingSafeEqual(candidate, target);

    if (!user) return { ok: false } as const;

    const now = new Date(nowMs);
    // §6.1: an expired lockout resets the counter.
    const lockoutExpired = lockedUntilMs > 0;
    const previousFailures = lockoutExpired ? 0 : (user.failedAttempts ?? 0);

    if (!equal) {
      // 5. Mismatch: count it, lock at the threshold.
      const failedAttempts = previousFailures + 1;
      const lockedUntil =
        failedAttempts >= MAX_FAILED_ATTEMPTS ? new Date(nowMs + LOCKOUT_DURATION_MS) : null;
      tx.update(users).set({ failedAttempts, lockedUntil, updatedAt: now }).where(eq(users.id, user.id)).run();
      return { ok: false } as const;
    }

    // 6. Match: reset the counter, clear the lockout.
    tx.update(users)
      .set({ failedAttempts: 0, lockedUntil: null, updatedAt: now })
      .where(eq(users.id, user.id))
      .run();
    return {
      ok: true,
      userId: user.id,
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
      const { userId } = outcome;
      const now = new Date();
      const sessionId = randomUUID();
      const accessToken = signAccessToken(userId, getJwtSecret(), ACCESS_TOKEN_TTL_SEC, sessionId);
      const rawRefreshToken = generateRefreshToken();
      const refreshTokenHash = hashRefreshToken(rawRefreshToken);
      const expiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_DAYS * 86400000);

      db.transaction((tx) => {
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
        expiresIn: ACCESS_TOKEN_TTL_SEC,
        tokenType: 'Bearer',
        // Wrapped vault key, as stored — the client unwraps it (A §3.2).
        vaultKeyEncrypted: b64(outcome.vaultKeyEncrypted),
        vaultKeyIv: b64(outcome.vaultKeyIv),
        vaultKeyTag: b64(outcome.vaultKeyTag),
      });
    },
  );
}
