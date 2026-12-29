/** @fileoverview Synthetic POST /api/v1/resources inputs (BE-RES-2, t_7d75c413).
 *
 * ADR-010 §5 makes the client choose the resource id, and §10 forbids two
 * resources of one vault sharing a secretIv. Every suite that creates
 * resources draws both from here so fixtures never collide by accident.
 *
 * Synthetic data only (SEC-001 AR-4): random bytes, never a real secret.
 */

import { randomBytes, randomUUID } from 'node:crypto';

/** A canonical lowercase UUID v4, as `crypto.randomUUID()` returns it. */
export function newResourceId(): string {
  return randomUUID();
}

/** A fresh random 12-byte IV, standard padded base64 (ADR-010 §3). */
export function freshIvB64(): string {
  return randomBytes(12).toString('base64');
}
