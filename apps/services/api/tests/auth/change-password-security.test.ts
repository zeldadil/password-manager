/** @fileoverview POST /auth/change-password on pm-v1 — security tests
 * (BE-OPB-6, t_b3c518e5; ADR-008 Part B §3, §4, Part C §8, AR-2).
 *
 * Test type: security (real Fastify server + migrated SQLite file, trace-level
 * log capture, pass-through spies on node:crypto and @password-manager/crypto,
 * and an SQLite trigger used as a fault injector).
 *
 * Covers (card AC3):
 *   - failure in the MIDDLE of the transaction → no mixed state: a trigger
 *     aborts the B §4 UPDATE after the old proof was verified and the counter
 *     reset already ran in the same transaction; afterwards EVERY column is
 *     as before (old verifier still valid, new one not, vault key, token_gen
 *     and failed_attempts unchanged, old tokens still valid), the client gets
 *     a 500 that carries none of the request values;
 *   - `newAuthProof` (and `oldAuthProof`) are never stored: their bytes appear
 *     in no column of any table after a change, raw or encoded;
 *   - `newAuthProof`, `oldAuthProof` never reach the logs, in any encoding,
 *     on the 200, 401, 400 and 500 paths (whole capture since createServer);
 *   - their wire copies are removed from request.body before any later hook
 *     runs (onResponse probe, 200/401/400);
 *   - C §8: no server-side derivation, no unwrap: unlockVaultKey /
 *     deriveVaultKey / registerMasterPassword never called; computation is
 *     one HMAC for the old proof + one for the new, randomBytes(32) for the
 *     new server salt.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import './test-env';
import * as nodeCrypto from 'node:crypto';
import * as pmCrypto from '@password-manager/crypto';
import { eq } from 'drizzle-orm';
import { users } from '../../src/schema';
import { createServer } from '../../src/server';
import { createTestServer, type TestServer } from '../helpers/test-server';
import {
  registerAccount,
  unlockAccount,
  syntheticAccount,
  syntheticChange,
  type PmV1TestAccount,
} from '../helpers/pm-v1-register';

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  const spied = {
    createHmac: vi.fn(actual.createHmac),
    timingSafeEqual: vi.fn(actual.timingSafeEqual),
    randomBytes: vi.fn(actual.randomBytes),
  };
  return { ...actual, ...spied, default: { ...actual, ...spied } };
});

vi.mock('@password-manager/crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@password-manager/crypto')>();
  return {
    ...actual,
    unlockVaultKey: vi.fn(actual.unlockVaultKey),
    deriveVaultKey: vi.fn(actual.deriveVaultKey),
    registerMasterPassword: vi.fn(actual.registerMasterPassword),
  };
});

const createHmacSpy = vi.mocked(nodeCrypto.createHmac);
const timingSafeEqualSpy = vi.mocked(nodeCrypto.timingSafeEqual);
const randomBytesSpy = vi.mocked(nodeCrypto.randomBytes);
const serverKdfSpies = [
  vi.mocked(pmCrypto.unlockVaultKey),
  vi.mocked(pmCrypto.deriveVaultKey),
  vi.mocked(pmCrypto.registerMasterPassword),
];

const wrongProof = () => nodeCrypto.randomBytes(32).toString('base64');

/** Every encoding a buffer could be logged or stored in. */
function encodings(b64: string): string[] {
  const bytes = Buffer.from(b64, 'base64');
  return [b64, bytes.toString('hex'), bytes.toString('base64url'), bytes.toString('hex').toUpperCase()];
}

describe('BE-OPB-6: change-password security (pm-v1)', () => {
  let t: TestServer;
  const logLines: string[] = [];
  /** Every proof sent in this suite — none may ever be logged. */
  const sentProofs: string[] = [];
  let n = 0;

  const change = async (payload: Record<string, unknown> | object) => {
    const { oldAuthProof, newAuthProof } = payload as Record<string, unknown>;
    for (const p of [oldAuthProof, newAuthProof]) if (typeof p === 'string') sentProofs.push(p);
    return t.server.inject({ method: 'POST', url: '/auth/change-password', payload });
  };
  const unlock = (payload: object) => t.server.inject({ method: 'POST', url: '/auth/unlock', payload });
  const row = (email: string) => t.db.select().from(users).where(eq(users.email, email)).get()!;

  async function freshAccount(): Promise<PmV1TestAccount> {
    n += 1;
    const a = syntheticAccount({ email: `cpsec${n}.opb6@example.test`, username: `cpsec${n}opb6` });
    await registerAccount(t.server, a);
    sentProofs.push(a.authProof);
    return a;
  }

  beforeAll(async () => {
    // Capture EVERY log line from server creation on (no reset later).
    t = await createTestServer('pm-opb6-sec-', {
      logger: { level: 'trace', stream: { write: (msg: string) => void logLines.push(msg) } },
    });
  });

  afterAll(async () => {
    await t.close();
  });

  // ── AC3: failure in the middle of the transaction ──────────────────────────

  describe('failure in the middle of the transaction → no mixed state', () => {
    const TRIGGER = 'opb6_fault_injector';

    afterAll(() => {
      t.db.$client.exec(`DROP TRIGGER IF EXISTS ${TRIGGER}`);
    });

    it('B §4 UPDATE aborted after the old proof matched: every column as before, old proof still valid, new proof not, old tokens alive, 500 without request values', async () => {
      const a = await freshAccount();
      // Two failures first, so the in-transaction counter reset (verify step 6)
      // is observable: if the rollback missed it, failed_attempts would read 0.
      await unlock({ identifier: a.email, authProof: wrongProof() });
      await unlock({ identifier: a.email, authProof: wrongProof() });
      const tokens = await unlockAccount(t.server, a); // resets to 0 …
      await unlock({ identifier: a.email, authProof: wrongProof() });
      await unlock({ identifier: a.email, authProof: wrongProof() }); // … and back to 2
      const before = row(a.email);
      expect(before.failedAttempts).toBe(2);

      // Fault injector: fires only on an UPDATE that sets token_gen, i.e. the
      // B §4 statement, AFTER verify-proof's counter-reset UPDATE has run in
      // the same transaction.
      t.db.$client.exec(
        `CREATE TRIGGER ${TRIGGER} AFTER UPDATE OF token_gen ON users
         BEGIN SELECT RAISE(ABORT, 'opb6 injected fault'); END`,
      );
      const { body, after } = syntheticChange(a);
      const res = await change(body);
      t.db.$client.exec(`DROP TRIGGER ${TRIGGER}`);

      expect(res.statusCode).toBe(500);
      for (const value of Object.values(body)) {
        if (value === body.identifier) continue;
        for (const enc of encodings(value)) expect(res.body).not.toContain(enc);
      }
      expect(res.body).not.toContain('opb6 injected fault');

      // Nothing half-applied — not even the counter reset that preceded the fault.
      expect(row(a.email)).toEqual(before);

      // Old record fully valid, new one not.
      expect((await unlock(after.unlockBody())).statusCode).toBe(401);
      expect((await t.server.inject({
        method: 'GET',
        url: '/api/v1/folders',
        headers: { authorization: `Bearer ${tokens.accessToken}` },
      })).statusCode).toBe(200);
      expect((await unlock(a.unlockBody())).statusCode).toBe(200);

      // And the same change succeeds once the fault is gone.
      expect((await change(syntheticChange(a).body)).statusCode).toBe(200);
      expect(row(a.email).tokenGen).toBe(1);
    });

    it('fault on the vault-key columns (BEFORE UPDATE OF vault_key_tag): same all-or-nothing outcome', async () => {
      const a = await freshAccount();
      const before = row(a.email);
      t.db.$client.exec(
        `CREATE TRIGGER ${TRIGGER} BEFORE UPDATE OF vault_key_tag ON users
         BEGIN SELECT RAISE(ABORT, 'opb6 injected fault'); END`,
      );
      const res = await change(syntheticChange(a).body);
      t.db.$client.exec(`DROP TRIGGER ${TRIGGER}`);
      expect(res.statusCode).toBe(500);
      expect(row(a.email)).toEqual(before);
      expect((await unlock(a.unlockBody())).statusCode).toBe(200);
    });
  });

  // ── AC3: newAuthProof never stored ─────────────────────────────────────────

  it('newAuthProof and oldAuthProof are stored nowhere: no column of any table holds their bytes, in any encoding', async () => {
    const a = await freshAccount();
    const { body } = syntheticChange(a);
    expect((await change(body)).statusCode).toBe(200);

    const needles = [body.newAuthProof, body.oldAuthProof].map((p) => Buffer.from(p, 'base64'));
    const textNeedles = [body.newAuthProof, body.oldAuthProof].flatMap(encodings);
    const sqlite = t.db.$client;
    const tables = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    let cells = 0;
    for (const { name } of tables) {
      for (const r of sqlite.prepare(`SELECT * FROM "${name}"`).all() as Array<Record<string, unknown>>) {
        for (const v of Object.values(r)) {
          cells += 1;
          if (Buffer.isBuffer(v)) {
            for (const needle of needles) expect(v.includes(needle)).toBe(false);
          } else if (typeof v === 'string') {
            for (const needle of textNeedles) expect(v).not.toContain(needle);
          }
        }
      }
    }
    expect(cells).toBeGreaterThan(0);
    // Only the HMAC of the new proof is stored (B §3).
    const stored = row(a.email);
    const expected = nodeCrypto
      .createHmac('sha256', stored.serverSalt)
      .update(Buffer.from(body.newAuthProof, 'base64'))
      .digest();
    expect(stored.verifierHash.equals(expected)).toBe(true);
  });

  // ── C §8: no derivation, computation shape ─────────────────────────────────

  it('C §8: change-password never calls unlockVaultKey / deriveVaultKey / registerMasterPassword (success, wrong, unknown)', async () => {
    for (const spy of serverKdfSpies) spy.mockClear();
    const a = await freshAccount();
    expect((await change(syntheticChange(a).body)).statusCode).toBe(200);
    expect((await change(syntheticChange(a, { oldAuthProof: wrongProof() }).body)).statusCode).toBe(401);
    expect((await change(syntheticChange(a, { identifier: 'ghost.cpsec@example.test' }).body)).statusCode).toBe(401);
    for (const spy of serverKdfSpies) expect(spy).not.toHaveBeenCalled();
  });

  it('computation shape: success = HMAC(old serverSalt, oldAuthProof) + timingSafeEqual + randomBytes(32) + HMAC(new serverSalt, newAuthProof)', async () => {
    const a = await freshAccount();
    const { body } = syntheticChange(a);
    const oldSalt = row(a.email).serverSalt;
    const start = {
      hmac: createHmacSpy.mock.calls.length,
      tse: timingSafeEqualSpy.mock.calls.length,
      rnd: randomBytesSpy.mock.calls.length,
    };
    expect((await change(body)).statusCode).toBe(200);
    const hmac = createHmacSpy.mock.calls.slice(start.hmac);
    const tse = timingSafeEqualSpy.mock.calls.slice(start.tse);
    const rnd = randomBytesSpy.mock.calls.slice(start.rnd);
    const newSalt = row(a.email).serverSalt;

    expect(hmac.map((c) => c[0])).toEqual(['sha256', 'sha256']);
    expect(Buffer.from(hmac[0]![1] as Buffer).equals(oldSalt)).toBe(true);
    expect(Buffer.from(hmac[1]![1] as Buffer).equals(newSalt)).toBe(true);
    expect(tse).toHaveLength(1);
    expect(rnd.map((c) => c[0])).toEqual([32]);
  });

  it('wrong old proof: nothing beyond the unlock computation (no new salt, no second HMAC)', async () => {
    const a = await freshAccount();
    const body = syntheticChange(a, { oldAuthProof: wrongProof() }).body; // built outside the window
    const start = { hmac: createHmacSpy.mock.calls.length, rnd: randomBytesSpy.mock.calls.length };
    expect((await change(body)).statusCode).toBe(401);
    expect(createHmacSpy.mock.calls.slice(start.hmac)).toHaveLength(1);
    expect(randomBytesSpy.mock.calls.slice(start.rnd)).toHaveLength(0);
  });

  // ── AR-2: logs (keep LAST: it scans everything the suite sent) ─────────────

  it('AR-2: the wire copies of oldAuthProof / newAuthProof are gone from request.body for every later hook (200, 401 and 400)', async () => {
    // A second server on the same DB, with a test-only onResponse hook that
    // records what the rest of the request lifecycle (hooks, error handler,
    // serializers, loggers) could still read from request.body.
    const seen: Array<Record<string, unknown>> = [];
    const probe = createServer({ logger: false });
    probe.addHook('onResponse', async (request) => {
      if (request.url === '/auth/change-password') seen.push({ ...(request.body as Record<string, unknown>) });
    });
    await probe.ready();
    try {
      const a = await freshAccount();
      const ok = syntheticChange(a);
      const bad = syntheticChange(ok.after, { oldAuthProof: wrongProof() });
      const short = syntheticChange(ok.after, { newVaultKeyIv: nodeCrypto.randomBytes(5).toString('base64') });
      const codes: number[] = [];
      for (const body of [ok.body, bad.body, short.body]) {
        sentProofs.push(body.oldAuthProof, body.newAuthProof);
        codes.push((await probe.inject({ method: 'POST', url: '/auth/change-password', payload: body })).statusCode);
      }
      expect(codes).toEqual([200, 401, 400]);
      expect(seen).toHaveLength(3);
      for (const body of seen) {
        expect(body).not.toHaveProperty('oldAuthProof');
        expect(body).not.toHaveProperty('newAuthProof');
        expect(body).toHaveProperty('identifier'); // the rest of the body is still there
      }
    } finally {
      await probe.close();
    }
  });

  it('newAuthProof / oldAuthProof never reach the logs, in any encoding, on 200, 401, 400 and 500 paths (whole capture since createServer)', async () => {
    const a = await freshAccount();
    // 200
    const ok = syntheticChange(a);
    expect((await change(ok.body)).statusCode).toBe(200);
    // 401 (wrong proof, unknown account, replayed old proof)
    await change(syntheticChange(ok.after, { oldAuthProof: wrongProof() }).body);
    await change(syntheticChange(ok.after, { identifier: 'ghost.logs@example.test' }).body);
    await change(ok.body);
    // 400 (wrong-size new proof; forbidden field next to valid proofs)
    await change(syntheticChange(ok.after, { newAuthProof: nodeCrypto.randomBytes(31).toString('base64') }).body);
    await change({ ...syntheticChange(ok.after).body, newPassword: 'synthetic phrase opb6 log' });

    expect(logLines.length).toBeGreaterThan(0);
    const all = logLines.join('\n');
    // Includes the 500 requests of the fault-injection tests above.
    expect(sentProofs.length).toBeGreaterThan(10);
    for (const p of sentProofs) {
      for (const enc of encodings(p)) expect(all).not.toContain(enc);
    }
    expect(all).not.toContain('synthetic phrase opb6 log');
  });
});
