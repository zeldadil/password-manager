/** @fileoverview token_gen revocation after a password change — integration +
 * security tests (BE-OPB-6, t_b3c518e5; ADR-008 Part B §5, Part C §9).
 *
 * Test type: integration + security (real Fastify server + migrated SQLite).
 *
 * Covers (card AC2 + AC3 "anciens jetons refusés"):
 *   - tokens issued by unlock carry the user's current token_gen (JWT claim +
 *     refresh-token prefix);
 *   - after POST /auth/change-password, EVERY token issued before it is
 *     rejected immediately, through every validation path:
 *       · access JWT on an /api/v1 route (requireActiveSession),
 *       · access JWT on GET /auth/status and POST /auth/lock (verifyJwtAuth),
 *       · refresh token on POST /auth/refresh (and nothing is rotated),
 *     for several sessions at once (all sessions, B §5 "revoke everything");
 *   - tokens issued AFTER the change (new unlock, new refresh) work and carry
 *     the new generation;
 *   - a correctly signed JWT whose token_gen is stale, ahead, or missing is
 *     rejected (forged with the server's own signing key);
 *   - a refresh token whose token_gen prefix is edited matches no row;
 *   - a FAILED change (wrong oldAuthProof) revokes nothing.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import './test-env';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { users, refreshTokens } from '../../src/schema';
import { getJwtSecret, verifyAccessToken, signAccessToken, hashRefreshToken } from '../../src/auth/jwt';
import { createTestServer, type TestServer } from '../helpers/test-server';
import {
  registerAccount,
  unlockAccount,
  syntheticAccount,
  syntheticChange,
  type PmV1TestAccount,
} from '../helpers/pm-v1-register';

type Tokens = Awaited<ReturnType<typeof unlockAccount>>;

describe('BE-OPB-6: token_gen revocation (B §5)', () => {
  let t: TestServer;
  let n = 0;

  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  const folders = (token: string) => t.server.inject({ method: 'GET', url: '/api/v1/folders', headers: bearer(token) });
  const status = (token: string) => t.server.inject({ method: 'GET', url: '/auth/status', headers: bearer(token) });
  const lock = (token: string) => t.server.inject({ method: 'POST', url: '/auth/lock', headers: bearer(token) });
  const refresh = (refreshToken: string) =>
    t.server.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken } });
  const change = (payload: object) => t.server.inject({ method: 'POST', url: '/auth/change-password', payload });
  const row = (email: string) => t.db.select().from(users).where(eq(users.email, email)).get()!;

  async function freshAccount(): Promise<{ account: PmV1TestAccount; id: string }> {
    n += 1;
    const account = syntheticAccount({ email: `tokgen${n}.opb6@example.test`, username: `tokgen${n}opb6` });
    const { id } = await registerAccount(t.server, account);
    return { account, id };
  }

  async function expectAccepted(tokens: Tokens) {
    expect((await folders(tokens.accessToken)).statusCode).toBe(200);
    expect((await status(tokens.accessToken)).statusCode).toBe(200);
  }

  beforeAll(async () => {
    t = await createTestServer('pm-opb6-tokgen-');
  });

  afterAll(async () => {
    await t.close();
  });

  it('unlock issues tokens carrying the current token_gen (claim + refresh prefix)', async () => {
    const { account } = await freshAccount();
    const tokens = await unlockAccount(t.server, account);
    expect(verifyAccessToken(tokens.accessToken, getJwtSecret()).tokenGen).toBe(0);
    expect(tokens.refreshToken.startsWith('0.')).toBe(true);
  });

  it('after a change, EVERY pre-change token is refused: access on /api/v1, /auth/status, /auth/lock; refresh on /auth/refresh — for all sessions', async () => {
    const { account } = await freshAccount();
    const sessionA = await unlockAccount(t.server, account);
    const sessionB = await unlockAccount(t.server, account);
    // A refreshed pair (issued by /auth/refresh, not by unlock) is revoked too.
    const refreshedRes = await refresh(sessionB.refreshToken);
    expect(refreshedRes.statusCode).toBe(200);
    const refreshed = refreshedRes.json() as { accessToken: string; refreshToken: string };
    for (const s of [sessionA]) await expectAccepted(s);
    expect((await folders(refreshed.accessToken)).statusCode).toBe(200);

    const { body, after } = syntheticChange(account);
    expect((await change(body)).statusCode).toBe(200);
    expect(row(account.email).tokenGen).toBe(1);

    for (const access of [sessionA.accessToken, refreshed.accessToken, sessionB.accessToken]) {
      expect((await folders(access)).statusCode).toBe(401);
      expect((await status(access)).statusCode).toBe(401);
      expect((await lock(access)).statusCode).toBe(401);
    }
    for (const rt of [sessionA.refreshToken, refreshed.refreshToken]) {
      const res = await refresh(rt);
      expect(res.statusCode).toBe(401);
      expect(res.json().accessToken).toBeUndefined();
    }

    // New unlock with the NEW proof: generation 1, accepted everywhere.
    const fresh = await unlockAccount(t.server, after);
    expect(verifyAccessToken(fresh.accessToken, getJwtSecret()).tokenGen).toBe(1);
    expect(fresh.refreshToken.startsWith('1.')).toBe(true);
    await expectAccepted(fresh);
    const rotated = await refresh(fresh.refreshToken);
    expect(rotated.statusCode).toBe(200);
    expect(verifyAccessToken(rotated.json().accessToken, getJwtSecret()).tokenGen).toBe(1);
    expect((rotated.json().refreshToken as string).startsWith('1.')).toBe(true);
  });

  it('a refused pre-change refresh token is NOT rotated (no new row, old row not revoked by the attempt)', async () => {
    const { account, id } = await freshAccount();
    const tokens = await unlockAccount(t.server, account);
    expect((await change(syntheticChange(account).body)).statusCode).toBe(200);
    const rowsBefore = t.db.select().from(refreshTokens).where(eq(refreshTokens.userId, id)).all();
    expect((await refresh(tokens.refreshToken)).statusCode).toBe(401);
    const rowsAfter = t.db.select().from(refreshTokens).where(eq(refreshTokens.userId, id)).all();
    expect(rowsAfter).toEqual(rowsBefore);
  });

  it('a FAILED change (wrong oldAuthProof) revokes nothing', async () => {
    const { account } = await freshAccount();
    const tokens = await unlockAccount(t.server, account);
    const res = await change(syntheticChange(account, { oldAuthProof: randomBytes(32).toString('base64') }).body);
    expect(res.statusCode).toBe(401);
    expect(row(account.email).tokenGen).toBe(0);
    await expectAccepted(tokens);
    expect((await refresh(tokens.refreshToken)).statusCode).toBe(200);
  });

  it('a correctly signed access JWT with a stale, ahead, or missing token_gen is refused', async () => {
    const { account, id } = await freshAccount();
    const live = await unlockAccount(t.server, account);
    const { sessionId } = verifyAccessToken(live.accessToken, getJwtSecret());
    expect((await change(syntheticChange(account).body)).statusCode).toBe(200); // token_gen = 1

    const secret = getJwtSecret();
    const current = signAccessToken(id, secret, 900, sessionId, 1);
    const stale = signAccessToken(id, secret, 900, sessionId, 0);
    const ahead = signAccessToken(id, secret, 900, sessionId, 2);
    // Same session, current generation: the token_gen check is what refuses
    // the other two, not the session lookup.
    expect((await folders(current)).statusCode).toBe(200);
    expect((await folders(stale)).statusCode).toBe(401);
    expect((await folders(ahead)).statusCode).toBe(401);

    // A pre-BE-OPB-6 token shape (no token_gen, no jti), validly signed.
    const b64url = (b: Buffer) => b.toString('base64url');
    const h = b64url(Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
    const nowSec = Math.floor(Date.now() / 1000);
    const p = b64url(
      Buffer.from(JSON.stringify({ userId: id, sessionId, iat: nowSec, exp: nowSec + 900, type: 'access' })),
    );
    const legacy = `${h}.${p}.${b64url(createHmac('sha256', secret).update(`${h}.${p}`).digest())}`;
    expect((await folders(legacy)).statusCode).toBe(401);
    expect((await status(legacy)).statusCode).toBe(401);
  });

  it('a refresh token whose token_gen prefix is edited matches no row (the hash covers the prefix)', async () => {
    const { account } = await freshAccount();
    const tokens = await unlockAccount(t.server, account);
    expect((await change(syntheticChange(account).body)).statusCode).toBe(200); // token_gen = 1
    const edited = `1.${tokens.refreshToken.slice(2)}`;
    expect((await refresh(edited)).statusCode).toBe(401);
  });

  it('a stored refresh token without a token_gen prefix (pre-BE-OPB-6 shape) is refused', async () => {
    const { account, id } = await freshAccount();
    const tokens = await unlockAccount(t.server, account);
    const { sessionId } = verifyAccessToken(tokens.accessToken, getJwtSecret());
    // Plant a legacy bare-hex token on the live session, as an old server would have.
    const legacy = randomBytes(32).toString('hex');
    const now = new Date();
    t.db
      .insert(refreshTokens)
      .values({
        id: randomUUID(),
        userId: id,
        tokenHash: hashRefreshToken(legacy),
        issuedAt: now,
        expiresAt: new Date(now.getTime() + 86400000),
        createdAt: now,
        updatedAt: now,
      })
      .run();
    t.db.$client
      .prepare('UPDATE sessions SET refresh_token_hash = ? WHERE id = ?')
      .run(hashRefreshToken(legacy), sessionId);
    expect((await refresh(legacy)).statusCode).toBe(401);
  });
});
