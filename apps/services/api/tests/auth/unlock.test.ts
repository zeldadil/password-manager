/** @fileoverview POST /auth/unlock on pm-v1 — integration tests (BE-OPB-5,
 * t_ee73a91a; ADR-008 A §3.2, C §8).
 *
 * Test type: integration (real Fastify server + migrated SQLite file + the REAL
 * pm-v1 client derivation from @password-manager/crypto/client).
 *
 * Covers (card AC1–AC3):
 *   - success through the full client flow: prelogin → derive → unlock → the
 *     CLIENT unwraps the returned vault key and gets the key it registered;
 *   - the server returns the wrapped vault key exactly as stored (never unwrapped);
 *   - wrong master password / wrong authProof / unknown account: same status,
 *     byte-identical body `{ "error": "Invalid credentials" }`;
 *   - identifier = email or username, lowercased and trimmed (A §3.2 step 1);
 *   - malformed bodies (incl. the legacy `{ masterPassword, email }`) → 400 that
 *     does not depend on whether the account exists;
 *   - authProof is not stored; verifier columns unchanged by an unlock.
 *
 * Replaces the legacy master-password suite (BE-002b). AR-4: synthetic data.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import './test-env';
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { users, sessions, refreshTokens } from '../../src/schema';
import { verifyAccessToken, getJwtSecret } from '../../src/auth/jwt';
import { createTestServer, type TestServer } from '../helpers/test-server';
import {
  derivedAccount,
  registerAccount,
  clientUnlock,
  sameVaultKey,
  syntheticAccount,
  type DerivedTestAccount,
} from '../helpers/pm-v1-register';

const PHRASE = 'synthetic unlock phrase 0001';
const OTHER_PHRASE = 'synthetic unlock phrase 0002';
const INVALID = { error: 'Invalid credentials' };

describe('BE-OPB-5: POST /auth/unlock (pm-v1)', () => {
  let t: TestServer;
  let account: DerivedTestAccount;
  let userId: string;

  const unlock = (payload: unknown) =>
    t.server.inject({ method: 'POST', url: '/auth/unlock', payload: payload as object });

  beforeAll(async () => {
    t = await createTestServer('pm-opb5-unlock-');
    account = await derivedAccount({
      email: 'unlock.opb5@example.test',
      username: 'unlockopb5',
      masterPassword: PHRASE,
    });
    userId = (await registerAccount(t.server, account)).id;
  });

  afterAll(async () => {
    await t.close();
  });

  // ── Success (AC2) ───────────────────────────────────────────────────────────

  it('full client flow: prelogin → derive → unlock → client unwraps its own vault key', async () => {
    const { preloginStatus, unlock: res, vaultKey } = await clientUnlock(t.server, account.email, PHRASE);
    expect(preloginStatus).toBe(200);
    expect(res.statusCode).toBe(200);
    expect(vaultKey).toBeDefined();
    expect(await sameVaultKey(vaultKey!, account.plaintextVaultKey)).toBe(true);
  });

  it('200 body has exactly the A §3.2 fields, in order', async () => {
    const res = await unlock(account.unlockBody());
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Object.keys(body)).toEqual([
      'accessToken',
      'refreshToken',
      'expiresIn',
      'tokenType',
      'vaultKeyEncrypted',
      'vaultKeyIv',
      'vaultKeyTag',
    ]);
    expect(body.tokenType).toBe('Bearer');
    expect(body.expiresIn).toBe(900);
  });

  it('returns the wrapped vault key exactly as registered/stored (the server does not unwrap it)', async () => {
    const body = (await unlock(account.unlockBody())).json();
    expect(body.vaultKeyEncrypted).toBe(account.registerBody.vaultKeyEncrypted);
    expect(body.vaultKeyIv).toBe(account.registerBody.vaultKeyIv);
    expect(body.vaultKeyTag).toBe(account.registerBody.vaultKeyTag);
    const row = t.db.select().from(users).where(eq(users.id, userId)).get()!;
    expect(Buffer.from(body.vaultKeyEncrypted, 'base64').equals(row.vaultKeyEncrypted)).toBe(true);
    expect(Buffer.from(body.vaultKeyIv, 'base64').equals(row.vaultKeyIv)).toBe(true);
    expect(Buffer.from(body.vaultKeyTag, 'base64').equals(row.vaultKeyTag)).toBe(true);
  });

  it('access token is a valid JWT for this user, 15-minute expiry', async () => {
    const before = Math.floor(Date.now() / 1000);
    const body = (await unlock(account.unlockBody())).json();
    const decoded = verifyAccessToken(body.accessToken, getJwtSecret());
    expect(decoded.userId).toBe(userId);
    expect(decoded.exp - before).toBeGreaterThanOrEqual(899);
    expect(decoded.exp - before).toBeLessThanOrEqual(901);
  });

  it('each unlock creates a session and a refresh token row, with a fresh refresh token', async () => {
    const a = (await unlock(account.unlockBody())).json();
    const b = (await unlock(account.unlockBody())).json();
    expect(a.refreshToken).not.toBe(b.refreshToken);
    const s = t.db.select().from(sessions).where(eq(sessions.userId, userId)).all();
    const r = t.db.select().from(refreshTokens).where(eq(refreshTokens.userId, userId)).all();
    expect(s.length).toBeGreaterThanOrEqual(2);
    expect(r.length).toBe(s.length);
  });

  it('identifier may be the username', async () => {
    expect((await unlock(account.unlockBody('unlockopb5'))).statusCode).toBe(200);
  });

  it('identifier is lowercased and trimmed (A §3.2 step 1)', async () => {
    expect((await unlock(account.unlockBody('  Unlock.OPB5@Example.TEST \t'))).statusCode).toBe(200);
    expect((await unlock(account.unlockBody(' UNLOCKOPB5 '))).statusCode).toBe(200);
  });

  it('the response carries no verifier or KDF material', async () => {
    const raw = (await unlock(account.unlockBody())).payload;
    for (const key of ['salt', 'verifierSecret', 'serverSalt', 'verifierHash', 'authProof', 'kdfParams']) {
      expect(raw).not.toContain(`"${key}"`);
    }
    const row = t.db.select().from(users).where(eq(users.id, userId)).get()!;
    for (const bytes of [row.salt, row.verifierSecret, row.serverSalt, row.verifierHash]) {
      expect(raw).not.toContain(bytes.toString('base64'));
    }
    expect(raw).not.toContain(account.authProof);
  });

  // ── Failures (AC1, AC3) ─────────────────────────────────────────────────────

  it('wrong master password (real derivation) → 401 Invalid credentials', async () => {
    const { unlock: res, vaultKey } = await clientUnlock(t.server, account.email, OTHER_PHRASE, {
      remoteAddress: '192.0.2.10',
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual(INVALID);
    expect(vaultKey).toBeUndefined();
    // Reset the counter for the following tests.
    expect((await unlock(account.unlockBody())).statusCode).toBe(200);
  });

  it('wrong authProof (random 32 bytes) → 401 Invalid credentials', async () => {
    const res = await unlock({ identifier: account.email, authProof: randomBytes(32).toString('base64') });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual(INVALID);
    expect((await unlock(account.unlockBody())).statusCode).toBe(200);
  });

  it('a valid proof of ANOTHER account does not unlock this one', async () => {
    const other = syntheticAccount({ email: 'unlock.other@example.test', username: 'unlockother' });
    await registerAccount(t.server, other);
    const res = await unlock({ identifier: account.email, authProof: other.authProof });
    expect(res.statusCode).toBe(401);
    expect((await unlock(other.unlockBody())).statusCode).toBe(200);
    expect((await unlock(account.unlockBody())).statusCode).toBe(200);
  });

  it('unknown account → same status, same bytes, same content-type as a wrong proof', async () => {
    const wrong = await unlock({ identifier: account.email, authProof: randomBytes(32).toString('base64') });
    const unknownEmail = await unlock({
      identifier: 'nobody.opb5@example.test',
      authProof: randomBytes(32).toString('base64'),
    });
    const unknownUsername = await unlock({ identifier: 'nobodyopb5', authProof: account.authProof });
    for (const res of [unknownEmail, unknownUsername]) {
      expect(res.statusCode).toBe(wrong.statusCode);
      expect(res.payload).toBe(wrong.payload);
      expect(res.headers['content-type']).toBe(wrong.headers['content-type']);
    }
    expect(wrong.statusCode).toBe(401);
    expect(JSON.parse(wrong.payload)).toEqual(INVALID);
    expect((await unlock(account.unlockBody())).statusCode).toBe(200);
  });

  it('unknown account through the full client flow (fake prelogin params) → same 401', async () => {
    const { preloginStatus, unlock: res } = await clientUnlock(t.server, 'ghost.opb5@example.test', PHRASE, {
      remoteAddress: '192.0.2.11',
    });
    expect(preloginStatus).toBe(200);
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual(INVALID);
  });

  it('unknown account writes nothing (no user row, no counter anywhere)', async () => {
    const before = t.db.select().from(users).all();
    await unlock({ identifier: 'nobody2.opb5@example.test', authProof: randomBytes(32).toString('base64') });
    const after = t.db.select().from(users).all();
    expect(after.length).toBe(before.length);
    expect(after.map((u) => [u.id, u.failedAttempts])).toEqual(before.map((u) => [u.id, u.failedAttempts]));
  });

  // ── Malformed bodies → 400, independent of the account ─────────────────────

  const proof32 = () => randomBytes(32).toString('base64');
  const malformed: Array<[string, (id: string) => unknown, string]> = [
    ['legacy { masterPassword, email } body', (id) => ({ masterPassword: PHRASE, email: id }), '/masterPassword'],
    [
      'masterPassword next to a valid proof',
      (id) => ({ identifier: id, authProof: proof32(), masterPassword: PHRASE }),
      '/masterPassword',
    ],
    ['unknown extra field', (id) => ({ identifier: id, authProof: proof32(), email: id }), '/email'],
    ['missing authProof', (id) => ({ identifier: id }), ''],
    ['authProof of 31 bytes', (id) => ({ identifier: id, authProof: randomBytes(31).toString('base64') }), '/authProof'],
    ['authProof of 33 bytes', (id) => ({ identifier: id, authProof: randomBytes(33).toString('base64') }), '/authProof'],
    ['authProof unpadded', (id) => ({ identifier: id, authProof: proof32().replace(/=+$/, '') }), '/authProof'],
    ['authProof url-safe alphabet', (id) => ({ identifier: id, authProof: '-_' + proof32().slice(2) }), '/authProof'],
    ['authProof not a string', (id) => ({ identifier: id, authProof: 12345 }), '/authProof'],
    ['identifier not a string', () => ({ identifier: 42, authProof: proof32() }), '/identifier'],
    ['identifier blank', () => ({ identifier: '   ', authProof: proof32() }), '/identifier'],
  ];

  for (const [name, build, field] of malformed) {
    it(`400 for ${name} — same answer for a known and an unknown identifier`, async () => {
      const known = await unlock(build(account.email));
      const unknown = await unlock(build('nobody3.opb5@example.test'));
      expect(known.statusCode).toBe(400);
      expect(unknown.statusCode).toBe(400);
      // ADR-004 envelope: only the per-request id and server time may differ.
      const strip = (payload: string) => {
        const parsed = JSON.parse(payload);
        delete parsed.header.id;
        delete parsed.header.servertime;
        return parsed;
      };
      expect(strip(unknown.payload)).toEqual(strip(known.payload));
      if (field) expect(known.payload).toContain(field);
    });
  }

  it('malformed bodies never move the lockout counter', async () => {
    const row = t.db.select().from(users).where(eq(users.id, userId)).get()!;
    expect(row.failedAttempts).toBe(0);
    expect(row.lockedUntil).toBeNull();
  });

  // ── Storage (A §4.3) ────────────────────────────────────────────────────────

  it('unlock leaves server_salt / verifier_hash untouched and never stores authProof', async () => {
    const before = t.db.select().from(users).where(eq(users.id, userId)).get()!;
    await unlock(account.unlockBody());
    const after = t.db.select().from(users).where(eq(users.id, userId)).get()!;
    expect(after.serverSalt.equals(before.serverSalt)).toBe(true);
    expect(after.verifierHash.equals(before.verifierHash)).toBe(true);
    const proof = Buffer.from(account.authProof, 'base64');
    for (const value of Object.values(after)) {
      if (Buffer.isBuffer(value)) expect(value.includes(proof)).toBe(false);
      if (typeof value === 'string') expect(value).not.toContain(account.authProof);
    }
  });
});

// ── t_b14f6627: the email match wins over a username match (A §3.2 step 1) ──

describe('t_b14f6627: unlock resolves an email to its owner, never to a username squatter', () => {
  // Same priority as prelogin (shared pickIdentifiedUser): a username shaped
  // like the victim's email must neither lock the victim out nor let the
  // squatter unlock under the victim's email with the squatter's own proof.
  // Both registration orders, so neither "first row" nor "last row" passes.
  // Since ADR-008 C §12 (t_f1a078ba) registration refuses a username with '@':
  // the squatter is a legacy row (C §12: dev accounts are not migrated), so its
  // username is set directly in the DB after a normal registration.
  let t: TestServer;
  let seq = 0;

  const unlock = (payload: unknown) =>
    t.server.inject({ method: 'POST', url: '/auth/unlock', payload: payload as object });

  beforeAll(async () => {
    t = await createTestServer('pm-b14f-unlock-');
  });

  afterAll(async () => {
    await t.close();
  });

  async function squat(order: 'attacker first' | 'victim first') {
    seq += 1;
    const victimEmail = `uvic${seq}@example.test`;
    const victim = syntheticAccount({ email: victimEmail, username: `usquatvictim${seq}` });
    const attacker = syntheticAccount({ email: `uatk${seq}@example.test`, username: `usquatter${seq}` });
    const refused = await t.server.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { ...attacker.registerBody, username: victimEmail },
    });
    expect(refused.statusCode).toBe(400);
    for (const acc of order === 'attacker first' ? [attacker, victim] : [victim, attacker]) {
      await registerAccount(t.server, acc);
    }
    // Legacy row: the squatter's username is the victim's email.
    t.db.update(users).set({ username: victimEmail }).where(eq(users.email, attacker.email)).run();
    return { victim, attacker, victimEmail };
  }

  it.each(['attacker first', 'victim first'] as const)(
    '%s: unlock(victim email, victim proof) → 200 with the victim wrapped vault key',
    async (order) => {
      const { victim, victimEmail } = await squat(order);
      for (const identifier of [victimEmail, ` ${victimEmail.toUpperCase()}\t`]) {
        const res = await unlock(victim.unlockBody(identifier));
        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(body.vaultKeyEncrypted).toBe(victim.registerBody.vaultKeyEncrypted);
        expect(body.vaultKeyIv).toBe(victim.registerBody.vaultKeyIv);
        expect(body.vaultKeyTag).toBe(victim.registerBody.vaultKeyTag);
      }
    },
  );

  it.each(['attacker first', 'victim first'] as const)(
    '%s: unlock(victim email, squatter proof) → 401, and the counter moves on the victim only',
    async (order) => {
      const { victim, attacker, victimEmail } = await squat(order);
      const res = await unlock({ identifier: victimEmail, authProof: attacker.authProof });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual(INVALID);
      const row = (email: string) => t.db.select().from(users).where(eq(users.email, email)).get()!;
      expect(row(victimEmail).failedAttempts).toBe(1);
      expect(row(attacker.email).failedAttempts).toBe(0);
      // Each account still unlocks through its own email.
      expect((await unlock(victim.unlockBody())).statusCode).toBe(200);
      expect((await unlock(attacker.unlockBody())).statusCode).toBe(200);
    },
  );
});
