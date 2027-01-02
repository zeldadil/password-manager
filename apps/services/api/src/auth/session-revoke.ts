/** @fileoverview Session (token family) revocation — ADR-008 C §13.
 *
 * One unlock starts one session: the token family. Every refresh token the
 * session ever held is a row of `refresh_tokens` bound to it by `session_id`
 * (hash only, never the token). The current one is `sessions.refresh_token_hash`;
 * every other bound row is a REPLACED token.
 *
 * - `revokeSession` ends a session: the current refresh token is revoked, the
 *   replaced-token records are deleted, and the session is soft-deleted, so the
 *   auth guard refuses its access tokens. POST /auth/lock and the replay path
 *   of POST /auth/refresh both call it ("same mechanism as a logout").
 * - `purgeEndedSessionRecords` deletes the replaced-token records of sessions
 *   that ended without a lock or a replay (expired, or auto-locked by
 *   inactivity), so the table does not grow without bound.
 *
 * Both run inside the caller's better-sqlite3 transaction.
 * AR-2: nothing here logs; callers never log a token or a hash.
 */

import { and, eq, inArray, isNotNull, lt, ne, notExists, or } from 'drizzle-orm';
import type { Db } from '../db';
import { refreshTokens, sessions } from '../schema';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type SessionRow = typeof sessions.$inferSelect;

/** Deletes the replaced-token records of one session (its current token's row is kept). */
function deleteReplacedRecords(tx: Tx, sessionId: string, currentHash: string): number {
  return tx
    .delete(refreshTokens)
    .where(and(eq(refreshTokens.sessionId, sessionId), ne(refreshTokens.tokenHash, currentHash)))
    .run().changes;
}

/**
 * Ends `session` now: revoke its current refresh token, drop its replaced-token
 * records, soft-delete the session. Idempotent on an already ended session.
 */
export function revokeSession(tx: Tx, session: Pick<SessionRow, 'id' | 'refreshTokenHash'>, now: Date): void {
  tx.update(refreshTokens)
    .set({ revokedAt: now, updatedAt: now })
    .where(eq(refreshTokens.tokenHash, session.refreshTokenHash))
    .run();
  deleteReplacedRecords(tx, session.id, session.refreshTokenHash);
  tx.update(sessions).set({ deletedAt: now, updatedAt: now }).where(eq(sessions.id, session.id)).run();
}

/**
 * Deletes the replaced-token records of every ended session: soft-deleted,
 * past `expires_at`, or idle for longer than `autoLockTimeoutMs`. The row of a
 * session's current token is kept, so a later refresh with it still gets the
 * same 401 as before this sweep. Returns the number of rows deleted.
 */
export function purgeEndedSessionRecords(tx: Tx, now: Date, autoLockTimeoutMs: number): number {
  const idleBefore = new Date(now.getTime() - autoLockTimeoutMs);
  const ended = tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(or(isNotNull(sessions.deletedAt), lt(sessions.expiresAt, now), lt(sessions.lastUsedAt, idleBefore)));
  const current = tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.id, refreshTokens.sessionId), eq(sessions.refreshTokenHash, refreshTokens.tokenHash)));
  return tx
    .delete(refreshTokens)
    .where(and(inArray(refreshTokens.sessionId, ended), notExists(current)))
    .run().changes;
}
