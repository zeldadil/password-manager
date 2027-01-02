/** @fileoverview Refresh endpoint — POST /auth/refresh (BE-002d, ADR-008 C §13).

 * Accepts a refresh token, validates it against the DB, enforces auto-lock
 * (configurable inactivity timeout, default 15 min), rotates the refresh
 * token, and returns a new short-lived access token.
 *
 * Flow (one IMMEDIATE transaction, so two concurrent requests with the same
 * token are serialized: the second one sees a replaced token):
 *   0. Purge the replaced-token records of ended sessions (ADR-008 C §13).
 *   1. Look up the live session whose CURRENT refresh token hash matches.
 *   2. No such session:
 *      - the hash is a REPLACED token of a live session → replay: revoke the
 *        whole session (token family) and log `refresh_token_reuse`;
 *      - otherwise (never issued, or its session already ended) → nothing.
 *      Both answer the same 401 "Invalid refresh token", byte for byte.
 *   3. Token record revoked/expired, or stale token_gen → 401 "revoked or expired".
 *   4. (now - session.lastUsedAt) > config.autoLockTimeoutMs → 401
 *      "Session expired due to inactivity. Please re-unlock."
 *   5. Otherwise: revoke the old refresh token (it stays bound to the session
 *      as a replaced token), issue a new one bound to the same session, update
 *      session.lastUsedAt, sign + return a new access token.
 *
 * Sleep/restart handling: the refresh token is stored hashed in the DB and
 * survives server restarts. The client holds the raw refresh token; after a
 * restart the client sends it to /auth/refresh to re-acquire an access token
 * without re-entering the master password — as long as the auto-lock timeout
 * has not elapsed.
 *
 * AR-2: No real secrets in logs — refresh tokens and their hashes are never
 * logged; the reuse event carries the session id and the client IP only.
 * AR-3: Positive + negative tests in tests/auth/refresh.test.ts and
 * tests/auth/refresh-reuse.test.ts.
 */

import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { db } from '../db';
import { sessions, refreshTokens } from '../schema';
import { eq, and, desc, isNull } from 'drizzle-orm';
import { config, accessTokenTtlSec } from '../config';
import {
  signAccessToken,
  generateRefreshToken,
  hashRefreshToken,
  getJwtSecret,
  currentTokenGen,
  refreshTokenGen,
} from './jwt';
import { purgeEndedSessionRecords, revokeSession, type Tx } from './session-revoke';
import { randomUUID } from 'node:crypto';

// ─── Types ─────────────────────────────────────────────────────────────────────

export interface RefreshBody {
  refreshToken: string;
}

export interface RefreshResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  tokenType: 'Bearer';
}

/** Result of the refresh transaction; HTTP replies are sent outside it. */
type RefreshOutcome =
  | { kind: 'invalid' }
  | { kind: 'replay'; sessionId: string }
  | { kind: 'revoked' }
  | { kind: 'idle' }
  | { kind: 'ok'; access: string; refresh: string; expiresIn: number };

// ─── Helpers ───────────────────────────────────────────────────────────────────

function authMissing(reply: FastifyReply) {
  return reply.code(401).send({
    error: 'Unauthorized',
    message: 'Missing or malformed refresh token',
  });
}

/** The 401 of a never-issued token. A detected replay answers exactly this too
 * (ADR-008 C §13), so the reply never confirms that a stolen token was genuine. */
function invalidRefreshToken(reply: FastifyReply) {
  return reply.code(401).send({
    error: 'Unauthorized',
    message: 'Invalid refresh token',
  });
}

function revokedOrExpired(reply: FastifyReply) {
  return reply.code(401).send({
    error: 'Unauthorized',
    message: 'Refresh token has been revoked or expired. Please re-unlock.',
  });
}

function findLiveSessionByCurrentHash(tx: Tx, tokenHash: string) {
  return tx
    .select()
    .from(sessions)
    .where(and(eq(sessions.refreshTokenHash, tokenHash), isNull(sessions.deletedAt)))
    .orderBy(desc(sessions.lastUsedAt))
    .limit(1)
    .get() ?? null;
}

/** The live session for which `tokenHash` is a REPLACED (rotated-out) token.
 * Called only after the current-hash lookup failed, so any row bound to a
 * live session here is, by construction, one it no longer holds. */
function findSessionOfReplacedToken(tx: Tx, tokenHash: string) {
  const row = tx
    .select({ id: sessions.id, refreshTokenHash: sessions.refreshTokenHash })
    .from(refreshTokens)
    .innerJoin(sessions, eq(refreshTokens.sessionId, sessions.id))
    .where(and(eq(refreshTokens.tokenHash, tokenHash), isNull(sessions.deletedAt)))
    .get();
  return row ?? null;
}

function findRefreshTokenRecord(tx: Tx, tokenHash: string) {
  return tx
    .select()
    .from(refreshTokens)
    .where(and(eq(refreshTokens.tokenHash, tokenHash), isNull(refreshTokens.deletedAt)))
    .limit(1)
    .get() ?? null;
}

function isTokenExpired(row: { expiresAt: Date } | null, now: Date): boolean {
  if (!row) return true;
  return row.expiresAt < now;
}

function isTokenRevoked(row: { revokedAt: Date | null } | null): boolean {
  if (!row) return true;
  return row.revokedAt !== null;
}

function runRefresh(refreshToken: string, now: Date): RefreshOutcome {
  const tokenHash = hashRefreshToken(refreshToken);

  return db.transaction(
    (tx): RefreshOutcome => {
      // 0. Records of sessions that already ended are not kept (§13).
      purgeEndedSessionRecords(tx, now, config.autoLockTimeoutMs);

      // 1. The session whose CURRENT token this is.
      const session = findLiveSessionByCurrentHash(tx, tokenHash);
      if (!session) {
        // 2. Replay of a replaced token → revoke the whole family.
        const family = findSessionOfReplacedToken(tx, tokenHash);
        if (family) {
          revokeSession(tx, family, now);
          return { kind: 'replay', sessionId: family.id };
        }
        return { kind: 'invalid' };
      }

      // 3. Token record expiry/revocation.
      const tokenRecord = findRefreshTokenRecord(tx, tokenHash);
      if (isTokenRevoked(tokenRecord) || isTokenExpired(tokenRecord, now)) {
        return { kind: 'revoked' };
      }

      // ── token_gen check (ADR-008 B §5, BE-OPB-6) ─────────────────────────
      // A refresh token issued before the user's last password change (or one
      // without a token_gen prefix) is revoked: same 401 as a revoked token,
      // and nothing is rotated.
      const tokenGen = currentTokenGen(session.userId);
      if (tokenGen === null || refreshTokenGen(refreshToken) !== tokenGen) {
        return { kind: 'revoked' };
      }

      // 4. Auto-lock check (BE-002d AC1).
      const lastUsed = session.lastUsedAt;
      if (lastUsed && now.getTime() - lastUsed.getTime() > config.autoLockTimeoutMs) {
        return { kind: 'idle' };
      }

      // Resolve the signing secret before any state change: getJwtSecret()
      // fails closed in production when JWT_SECRET is unset, and the throw
      // rolls this transaction back, so the caller's refresh token is not
      // consumed (t_1c17cfc8).
      const jwtSecret = getJwtSecret();

      // 5. Rotate (BE-002d AC1). The old row keeps its session_id (set at
      // unlock or by the previous rotation): it is now a replaced token of
      // this session (ADR-008 C §13).
      const newRawRefreshToken: string = generateRefreshToken(tokenGen);
      const newRefreshTokenHash = hashRefreshToken(newRawRefreshToken);

      tx.update(refreshTokens)
        .set({ revokedAt: now, updatedAt: now })
        .where(eq(refreshTokens.tokenHash, tokenHash))
        .run();

      tx.insert(refreshTokens)
        .values({
          id: randomUUID(),
          userId: session.userId,
          sessionId: session.id,
          tokenHash: newRefreshTokenHash,
          issuedAt: now,
          expiresAt: new Date(now.getTime() + 30 * 86400000), // 30 days
          createdAt: now,
          updatedAt: now,
        })
        .run();

      tx.update(sessions)
        .set({ refreshTokenHash: newRefreshTokenHash, lastUsedAt: now, updatedAt: now })
        .where(eq(sessions.id, session.id))
        .run();

      // ADR-008 C §14: lifetime = expiresIn = AUTO_LOCK_TIMEOUT_MS (seconds).
      const ttlSec = accessTokenTtlSec();
      const accessToken = signAccessToken(session.userId, jwtSecret, ttlSec, session.id, tokenGen);
      return { kind: 'ok', access: accessToken, refresh: newRawRefreshToken, expiresIn: ttlSec };
    },
    { behavior: 'immediate' },
  );
}

// ─── Plugin ────────────────────────────────────────────────────────────────────

export function refreshPlugin(server: FastifyInstance): void {
  server.post<{ Body: RefreshBody; Reply: RefreshResponse }>(
    '/auth/refresh',
    {
      schema: {
        body: {
          type: 'object',
          properties: {
            refreshToken: { type: 'string' },
          },
        },
        response: {
          200: {
            type: 'object',
            properties: {
              accessToken: { type: 'string' },
              refreshToken: { type: 'string' },
              expiresIn: { type: 'integer' },
              tokenType: { type: 'string', enum: ['Bearer'] },
            },
          },
          401: {
            description: 'Unauthorized — invalid, replayed, expired, revoked, or auto-locked refresh token',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    error: { type: 'string' },
                    message: { type: 'string' },
                  },
                },
              },
            },
          },
        },
      },
    },
    async (request: FastifyRequest<{ Body: RefreshBody }>, reply: FastifyReply) => {
      const { refreshToken } = request.body;

      if (typeof refreshToken !== 'string' || !refreshToken) {
        return authMissing(reply);
      }

      const outcome = runRefresh(refreshToken, new Date());

      switch (outcome.kind) {
        case 'invalid':
          return invalidRefreshToken(reply);
        case 'replay':
          // SEC-001 Vector 4: session id + client IP only — no token, no hash.
          request.log.warn(
            { securityEvent: 'refresh_token_reuse', sessionId: outcome.sessionId, ip: request.ip },
            'security event: refresh token reuse — session revoked (ADR-008 C §13)',
          );
          return invalidRefreshToken(reply);
        case 'revoked':
          return revokedOrExpired(reply);
        case 'idle':
          return reply.code(401).send({
            error: 'Unauthorized',
            message: 'Session expired due to inactivity. Please re-unlock.',
          });
        case 'ok':
          return reply.code(200).send({
            accessToken: outcome.access,
            refreshToken: outcome.refresh,
            expiresIn: outcome.expiresIn,
            tokenType: 'Bearer',
          });
      }
    },
  );
}
