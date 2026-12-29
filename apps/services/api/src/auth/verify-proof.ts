/** @fileoverview pm-v1 authProof verification, shared by POST /auth/unlock and
 * POST /auth/change-password (ADR-008 Part A §3.2, §6; Part B §1; Part C §6).
 *
 * Extracted unchanged from unlock.ts (BE-OPB-5, t_ee73a91a) by BE-OPB-6
 * (t_b3c518e5): B §1 requires the old proof of a password change to be checked
 * "exactly as unlock does", with the "same lockout / rate-limit rules" — so
 * both routes call this one function rather than two copies.
 *
 * Processing, in the order of A §3.2:
 *   1. Look up the user by identifier (lowercased, trimmed; email or username),
 *      with the same predicate as prelogin (prelogin.ts).
 *   2. Account locked out (locked_until > now, §6.2) → failure, nothing compared.
 *   3. candidate = HMAC-SHA256(key = serverSalt, message = authProof). Unknown
 *      account → a per-request random 32-byte serverSalt.
 *   4. timingSafeEqual(candidate, verifierHash). Unknown account → a random
 *      32-byte target, so the comparison always executes and always fails.
 *   5. Mismatch → failed_attempts + 1, lockout at MAX_FAILED_ATTEMPTS for
 *      LOCKOUT_DURATION_MS (§6.1).
 *   6. Match → failed_attempts = 0, locked_until = NULL.
 *   A lockout that has expired resets the counter (§6.1) before step 5/6.
 *
 * The function is synchronous and takes the caller's transaction: the caller
 * wraps it in ONE better-sqlite3 `db.transaction`, so there is no `await`
 * between reading the counter and writing it back, and change-password can
 * apply its updates in the same transaction as the verification.
 *
 * AR-2: `authProof` is zeroed as soon as the candidate is computed (or at once
 * for a locked account). Nothing here writes to the log.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Db } from '../db';
import { users } from '../schema';
import { identifierMatch, pickIdentifiedUser } from './prelogin';
import { SERVER_SALT_BYTES } from './register';

/** A §6.1 — carried over unchanged from the legacy route. */
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCKOUT_DURATION_MS = 15 * 60 * 1000; // 15 minutes

/** verifierHash size (HMAC-SHA256 output, A §4.2). */
export const VERIFIER_HASH_BYTES = 32;

/** A §3.2 / B §1 — the single failure body, for every cause. */
export const INVALID_CREDENTIALS = 'Invalid credentials';

/** The transaction handle `db.transaction()` passes to its callback. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export type UserRow = typeof users.$inferSelect;

export type ProofOutcome = { ok: false } | { ok: true; user: UserRow };

/** A §3.2 steps 1–6, synchronously, inside the caller's transaction.
 * Consumes (zeroes) `authProof`. */
export function verifyAuthProofTx(tx: Tx, identifier: string, authProof: Buffer, nowMs: number): ProofOutcome {
  // 1. Lookup.
  const rows = tx.select().from(users).where(identifierMatch(identifier)).limit(2).all();
  const user = pickIdentifiedUser(rows, identifier);

  // 2. Lockout: failure without comparing anything (§6.2).
  const lockedUntilMs = user?.lockedUntil ? user.lockedUntil.getTime() : 0;
  if (user && lockedUntilMs > nowMs) {
    authProof.fill(0);
    return { ok: false };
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

  if (!user) return { ok: false };

  const now = new Date(nowMs);
  // §6.1: an expired lockout resets the counter.
  const lockoutExpired = lockedUntilMs > 0;
  const previousFailures = lockoutExpired ? 0 : (user.failedAttempts ?? 0);

  if (!equal) {
    // 5. Mismatch: count it, lock at the threshold.
    const failedAttempts = previousFailures + 1;
    const lockedUntil = failedAttempts >= MAX_FAILED_ATTEMPTS ? new Date(nowMs + LOCKOUT_DURATION_MS) : null;
    tx.update(users).set({ failedAttempts, lockedUntil, updatedAt: now }).where(eq(users.id, user.id)).run();
    return { ok: false };
  }

  // 6. Match: reset the counter, clear the lockout.
  tx.update(users).set({ failedAttempts: 0, lockedUntil: null, updatedAt: now }).where(eq(users.id, user.id)).run();
  return { ok: true, user: { ...user, failedAttempts: 0, lockedUntil: null, updatedAt: now } };
}
