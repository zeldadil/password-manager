/** @fileoverview pm-v1 unlock — wrong proof, lockout and return to normal
 * (BE-OPB-5, t_ee73a91a; ADR-008 A §3.2 steps 2/5/6, §6.1, §6.2, §6.3).
 *
 * Test type: integration + security (real Fastify server + migrated SQLite).
 *
 * Covers (card AC1 + AC3):
 *   - 4 consecutive failures: not locked; the 5th locks the account for 15 min;
 *   - while locked, even the correct authProof gets the SAME 401 body, by email
 *     and by username, and nothing is counted;
 *   - lockout state is not observable: unknown account / locked account / wrong
 *     proof give byte-identical answers;
 *   - return to normal: 1 s before expiry still refused, after expiry the
 *     correct proof succeeds and resets the counter; a wrong proof after expiry
 *     counts from 1 again;
 *   - a success resets the counter; the counter is per account;
 *   - concurrent wrong attempts cannot slip past the threshold (atomic counter);
 *   - prelogin calls never touch failed_attempts (A §6.3).
 *
 * Replaces the legacy master-password suite (BE-002e). AR-4: synthetic data.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import './test-env';
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { users } from '../../src/schema';
import { LOCKOUT_DURATION_MS, MAX_FAILED_ATTEMPTS } from '../../src/auth/unlock';
import { createTestServer, type TestServer } from '../helpers/test-server';
import { registerAccount, syntheticAccount, type PmV1TestAccount } from '../helpers/pm-v1-register';

const INVALID = { error: 'Invalid credentials' };
const wrongProof = () => randomBytes(32).toString('base64');

describe('BE-OPB-5: unlock lockout (pm-v1)', () => {
  let t: TestServer;
  let n = 0;

  const unlock = (payload: object) => t.server.inject({ method: 'POST', url: '/auth/unlock', payload });
  const row = (a: PmV1TestAccount) => t.db.select().from(users).where(eq(users.email, a.email)).get()!;

  async function freshAccount(): Promise<PmV1TestAccount> {
    n += 1;
    const a = syntheticAccount({ email: `lockout${n}.opb5@example.test`, username: `lockout${n}opb5` });
    await registerAccount(t.server, a);
    return a;
  }

  async function fail(a: PmV1TestAccount, times: number) {
    for (let i = 0; i < times; i++) {
      const res = await unlock({ identifier: a.email, authProof: wrongProof() });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual(INVALID);
    }
  }

  beforeAll(async () => {
    t = await createTestServer('pm-opb5-lockout-');
  });

  afterAll(async () => {
    await t.close();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('constants are the A §6.1 values (5 failures, 15 minutes)', () => {
    expect(MAX_FAILED_ATTEMPTS).toBe(5);
    expect(LOCKOUT_DURATION_MS).toBe(15 * 60 * 1000);
  });

  it('4 consecutive failures do not lock; the correct proof still works', async () => {
    const a = await freshAccount();
    await fail(a, 4);
    expect(row(a).failedAttempts).toBe(4);
    expect(row(a).lockedUntil).toBeNull();
    expect((await unlock(a.unlockBody())).statusCode).toBe(200);
  });

  it('the 5th failure locks the account for 15 minutes (DB state)', async () => {
    const a = await freshAccount();
    const t0 = Date.now();
    await fail(a, 5);
    const r = row(a);
    expect(r.failedAttempts).toBe(5);
    expect(r.lockedUntil).not.toBeNull();
    // locked_until is stored with 1 s precision (drizzle `timestamp` mode).
    const delta = r.lockedUntil!.getTime() - t0;
    expect(delta).toBeGreaterThan(LOCKOUT_DURATION_MS - 2000);
    expect(delta).toBeLessThanOrEqual(LOCKOUT_DURATION_MS + 1000);
  });

  it('while locked: the correct proof is refused with the same body, by email and by username', async () => {
    const a = await freshAccount();
    await fail(a, 5);
    const byEmail = await unlock(a.unlockBody());
    const byUsername = await unlock(a.unlockBody(a.username));
    for (const res of [byEmail, byUsername]) {
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual(INVALID);
    }
  });

  it('while locked: attempts are not counted and the lockout is not extended', async () => {
    const a = await freshAccount();
    await fail(a, 5);
    const lockedUntil = row(a).lockedUntil!.getTime();
    await fail(a, 3);
    await unlock(a.unlockBody());
    expect(row(a).failedAttempts).toBe(5);
    expect(row(a).lockedUntil!.getTime()).toBe(lockedUntil);
  });

  it('lockout is not observable: locked, wrong proof and unknown account answer identically', async () => {
    const locked = await freshAccount();
    await fail(locked, 5);
    const other = await freshAccount();
    const responses = [
      await unlock(locked.unlockBody()),
      await unlock({ identifier: other.email, authProof: wrongProof() }),
      await unlock({ identifier: 'nobody.lockout@example.test', authProof: wrongProof() }),
    ];
    for (const res of responses) {
      expect(res.statusCode).toBe(401);
      expect(res.payload).toBe(responses[0]!.payload);
      expect(res.headers['content-type']).toBe(responses[0]!.headers['content-type']);
      expect(Object.keys(res.headers).sort()).toEqual(Object.keys(responses[0]!.headers).sort());
    }
    expect(JSON.parse(responses[0]!.payload)).toEqual(INVALID);
  });

  it('return to normal: refused 1 s before expiry, accepted after expiry, counter reset', async () => {
    const a = await freshAccount();
    await fail(a, 5);
    const lockedUntil = row(a).lockedUntil!.getTime();

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(lockedUntil - 1000);
    expect((await unlock(a.unlockBody())).statusCode).toBe(401);
    expect(row(a).failedAttempts).toBe(5);

    vi.setSystemTime(lockedUntil + 1000);
    const res = await unlock(a.unlockBody());
    expect(res.statusCode).toBe(200);
    expect(row(a).failedAttempts).toBe(0);
    expect(row(a).lockedUntil).toBeNull();
  });

  it('after expiry a wrong proof counts from 1 again (no immediate re-lock)', async () => {
    const a = await freshAccount();
    await fail(a, 5);
    const lockedUntil = row(a).lockedUntil!.getTime();

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(lockedUntil + 1000);
    await fail(a, 1);
    expect(row(a).failedAttempts).toBe(1);
    expect(row(a).lockedUntil).toBeNull();
    expect((await unlock(a.unlockBody())).statusCode).toBe(200);
  });

  it('after expiry, 5 new failures lock again', async () => {
    const a = await freshAccount();
    await fail(a, 5);
    const firstLock = row(a).lockedUntil!.getTime();

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(firstLock + 1000);
    await fail(a, 5);
    expect(row(a).failedAttempts).toBe(5);
    expect(row(a).lockedUntil!.getTime()).toBeGreaterThan(firstLock);
    expect((await unlock(a.unlockBody())).statusCode).toBe(401);
  });

  it('a success resets the counter (3 failures, success, 4 failures → still not locked)', async () => {
    const a = await freshAccount();
    await fail(a, 3);
    expect((await unlock(a.unlockBody())).statusCode).toBe(200);
    expect(row(a).failedAttempts).toBe(0);
    await fail(a, 4);
    expect(row(a).lockedUntil).toBeNull();
    expect((await unlock(a.unlockBody())).statusCode).toBe(200);
  });

  it('the counter is per account: locking A does not affect B', async () => {
    const a = await freshAccount();
    const b = await freshAccount();
    await fail(a, 5);
    expect(row(b).failedAttempts).toBe(0);
    expect((await unlock(b.unlockBody())).statusCode).toBe(200);
  });

  it('concurrent wrong attempts cannot slip past the threshold', async () => {
    const a = await freshAccount();
    const results = await Promise.all(
      Array.from({ length: 12 }, () => unlock({ identifier: a.email, authProof: wrongProof() })),
    );
    for (const res of results) expect(res.statusCode).toBe(401);
    expect(row(a).failedAttempts).toBe(MAX_FAILED_ATTEMPTS);
    expect(row(a).lockedUntil).not.toBeNull();
    expect((await unlock(a.unlockBody())).statusCode).toBe(401);
  });

  it('prelogin never touches failed_attempts (A §6.3)', async () => {
    const a = await freshAccount();
    await fail(a, 2);
    for (let i = 0; i < 25; i++) {
      await t.server.inject({
        method: 'POST',
        url: '/auth/prelogin',
        payload: { identifier: a.email },
        remoteAddress: '192.0.2.50',
      });
    }
    expect(row(a).failedAttempts).toBe(2);
    expect(row(a).lockedUntil).toBeNull();
    expect((await unlock(a.unlockBody())).statusCode).toBe(200);
  });
});
