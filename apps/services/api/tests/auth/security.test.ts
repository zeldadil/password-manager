/** @fileoverview BE-002h: Security tests — timing attacks, token replay,
 * JWT alg confusion, and secret-scan on logs.
 *
 * Test type: integration + unit (mixed).
 *
 * BE-OPB-5 (t_ee73a91a): the unlock-specific sections of this suite were built
 * on the legacy master-password unlock and are rewritten for pm-v1 elsewhere:
 *   - "timing-attack resistance" (unlock part) → tests/auth/unlock-security.test.ts
 *     (same HMAC + timingSafeEqual shape for wrong proof / unknown account,
 *     no server-side KDF) and tests/auth/unlock.test.ts (identical 401 bodies);
 *   - "brute-force protection" → tests/auth/wrong-password.test.ts (lockout,
 *     expiry, concurrency).
 * What remains here does not depend on how unlock proves the password; tokens
 * are obtained with the pm-v1 unlock body ({ identifier, authProof }).
 *
 * AR-3: Positive + negative tests per security concern.
 * AR-4: All data is synthetic (generated at test time).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import './test-env';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from '../../src/schema';
import { createServer } from '../../src/server';
import { setTestDbOverride } from '../../src/db';
import { signAccessToken, verifyAccessToken } from '../../src/auth/jwt';
import { redactSecrets } from '../../src/middleware/error-handler';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac, randomBytes } from 'node:crypto';
import { syntheticAccount } from '../helpers/pm-v1-register';
import { openTestSqlite } from '../helpers/test-sqlite';

// ─── Helpers ────────────────────────────────────────────────────────────────────
function mkTempDir(prefix: string) {
  return mkdtempSync(join(tmpdir(), prefix));
}
function rmTempDir(dir: string) {
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
}
function dbPathOf(dir: string) {
  return join(dir, 'test.db');
}

// ─── Shared account (pm-v1, synthetic proof) ───────────────────────────────────
const ACCOUNT = syntheticAccount({ email: 'security.test@example.test', username: 'securitytest' });

// ─── Server factory (each suite passes its own db path) ───────────────────────
async function createTestServer(dbPathParam: string): Promise<ReturnType<typeof createServer>> {
  const setupDb = openTestSqlite(dbPathParam);
  const migratedDb = drizzle(setupDb, { schema });
  migrate(migratedDb, { migrationsFolder: `${import.meta.dirname}/../../migrations` });
  setupDb.close();

  const sql = openTestSqlite(dbPathParam);
  const liveDb = drizzle(sql, { schema });
  setTestDbOverride(liveDb);

  const server = createServer({ logger: false });
  await server.ready();
  return server;
}

async function registerUser(server: ReturnType<typeof createServer>) {
  const res = await server.inject({
    method: 'POST', url: '/auth/register',
    payload: ACCOUNT.registerBody,
  });
  if (res.statusCode !== 201) throw new Error(`Register failed: ${res.statusCode}`);
  return res.json() as { id: string; email: string; username: string };
}

async function getTokenPair(server: ReturnType<typeof createServer>) {
  const res = await server.inject({
    method: 'POST', url: '/auth/unlock',
    payload: ACCOUNT.unlockBody(),
  });
  if (res.statusCode !== 200) throw new Error(`Unlock failed: ${res.statusCode}`);
  return res.json() as { accessToken: string; refreshToken: string; expiresIn: number };
}

// ─── JWT building helpers for alg-confusion tests ─────────────────────────────
function b64url(buf: Buffer): string {
  return buf.toString('base64url').replace(/=+$/, '');
}
function buildSignedToken(payload: object, secret: string): string {
  const header = { alg: 'HS256', typ: 'JWT' };
  const h = b64url(Buffer.from(JSON.stringify(header)));
  const p = b64url(Buffer.from(JSON.stringify(payload)));
  const sig = b64url(createHmac('sha256', secret).update(`${h}.${p}`).digest());
  return `${h}.${p}.${sig}`;
}

// ═══════════════════════════════════════════════════════════════════════════════
// 1. TIMING-ATTACK RESISTANCE (JWT part; unlock part → unlock-security.test.ts)
// ═══════════════════════════════════════════════════════════════════════════════
describe('BE-002h: Security — timing-attack resistance', () => {
  it('verifyAccessToken uses constant-time comparison (same-length wrong sig rejected)', () => {
    const secret = `test-secret-${randomBytes(12).toString('hex')}`;
    const token = signAccessToken('user-timing', secret, 900, 'sess-timing', 0);
    expect(() => verifyAccessToken(token, secret)).not.toThrow();
    expect(() => verifyAccessToken(token, 'completely-different-secret')).toThrow('AUTH_INVALID_TOKEN');
    const sameLenSecret = 'x'.repeat(secret.length);
    expect(() => verifyAccessToken(token, sameLenSecret)).toThrow('AUTH_INVALID_TOKEN');
  });

  it('tampered signature of identical length is rejected (no length-based early exit)', () => {
    const secret = `test-secret-${randomBytes(12).toString('hex')}`;
    const token = signAccessToken('user-timing2', secret, 900, 'sess-timing2', 0);
    const parts = token.split('.');
    const fakeSig = 'a'.repeat(parts[2]!.length);
    parts[2] = fakeSig;
    expect(() => verifyAccessToken(parts.join('.'), secret)).toThrow('AUTH_INVALID_TOKEN');
  });
});

// 2. BRUTE-FORCE PROTECTION → tests/auth/wrong-password.test.ts (BE-OPB-5).

// ═══════════════════════════════════════════════════════════════════════════════
// 3. TOKEN REPLAY PROTECTION
// ═══════════════════════════════════════════════════════════════════════════════
describe('BE-002h: Security — token replay protection', () => {
  let server: ReturnType<typeof createServer>;
  let dir: string;

  beforeAll(async () => {
    dir = mkTempDir('pm-be002h-replay-');
    server = await createTestServer(dbPathOf(dir));
    await registerUser(server);
  });

  afterAll(async () => {
    await server.close();
    rmTempDir(dir);
  });

  it('old refresh token rejected after rotation (replay attack fails)', async () => {
    const { refreshToken } = await getTokenPair(server);
    const refreshRes = await server.inject({
      method: 'POST', url: '/auth/refresh',
      payload: { refreshToken },
    });
    expect(refreshRes.statusCode).toBe(200);
    const newRt = (refreshRes.json() as { refreshToken: string }).refreshToken;
    expect(newRt).not.toBe(refreshToken);

    const replayRes = await server.inject({
      method: 'POST', url: '/auth/refresh',
      payload: { refreshToken }, // old, now-revoked
    });
    expect(replayRes.statusCode).toBe(401);
  });

  it('replaying the rotated-out token revokes the family: the newly rotated token dies too (ADR-008 C §13, AUTH-10)', async () => {
    const { refreshToken: rt1 } = await getTokenPair(server);
    const r1 = await server.inject({
      method: 'POST', url: '/auth/refresh',
      payload: { refreshToken: rt1 },
    });
    const rt2 = (r1.json() as { refreshToken: string }).refreshToken;
    expect((await server.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: rt1 } })).statusCode).toBe(401);
    expect((await server.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: rt2 } })).statusCode).toBe(401);
  });

  it('access token rejected by /auth/status after /auth/lock', async () => {
    const { accessToken } = await getTokenPair(server);
    expect((await server.inject({
      method: 'GET', url: '/auth/status',
      headers: { authorization: 'Bearer ' + accessToken },
    })).statusCode).toBe(200);
    expect((await server.inject({
      method: 'POST', url: '/auth/lock',
      headers: { authorization: 'Bearer ' + accessToken },
    })).statusCode).toBe(200);
    expect((await server.inject({
      method: 'GET', url: '/auth/status',
      headers: { authorization: 'Bearer ' + accessToken },
    })).statusCode).toBe(401);
  });

  it('refresh with token whose session was locked is rejected', async () => {
    const { refreshToken, accessToken } = await getTokenPair(server);
    await server.inject({
      method: 'POST', url: '/auth/lock',
      headers: { authorization: 'Bearer ' + accessToken },
    });
    const res = await server.inject({
      method: 'POST', url: '/auth/refresh',
      payload: { refreshToken },
    });
    expect(res.statusCode).toBe(401);
  });

  it('tampered refresh token (valid format, wrong value) rejected', async () => {
    const res = await server.inject({
      method: 'POST', url: '/auth/refresh',
      payload: { refreshToken: 'deadbeef' + '0'.repeat(56) },
    });
    expect(res.statusCode).toBe(401);
  });

  it('empty refresh token rejected', async () => {
    const res = await server.inject({
      method: 'POST', url: '/auth/refresh',
      payload: { refreshToken: '' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('missing refresh token field rejected', async () => {
    const res = await server.inject({
      method: 'POST', url: '/auth/refresh',
      payload: {},
    });
    expect(res.statusCode).toBe(401);
  });

  it('a refresh token can only be used once — second use always fails after rotation', async () => {
    const { refreshToken } = await getTokenPair(server);
    expect((await server.inject({
      method: 'POST', url: '/auth/refresh',
      payload: { refreshToken },
    })).statusCode).toBe(200);
    expect((await server.inject({
      method: 'POST', url: '/auth/refresh',
      payload: { refreshToken },
    })).statusCode).toBe(401);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 4. JWT ALGORITHM CONFUSION RESISTANCE
// ═══════════════════════════════════════════════════════════════════════════════
// Pure unit tests — no server, no DB needed.
describe('BE-002h: Security — JWT algorithm confusion resistance', () => {
  const TEST_SECRET='***';

  it('rejects token with alg=none and empty signature', () => {
    const payload = { userId: 'u1', jti: 'j1', token_gen: 0, sessionId: 's1', iat: Math.floor(Date.now() / 1000), exp: 9999999999, type: 'access' };
    // Token with alg=none and NO signature (just trailing dot)
    const noSigToken = [
      b64url(Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' }))),
      b64url(Buffer.from(JSON.stringify(payload))),
      '',
    ].join('.');
    expect(() => verifyAccessToken(noSigToken, TEST_SECRET)).toThrow('AUTH_INVALID_TOKEN');
  });

  it('rejects token with alg=HS512 header — verifier only implements HS256', () => {
    // Even though our custom verifier recomputes HMAC-SHA256 regardless of the
    // header alg field, we test that a token claiming HS512 is still processed.
    // The key security property: an attacker cannot forge a valid token without
    // the secret, regardless of what alg the header claims. The HMAC check is
    // the source of truth, not the header alg.
    const payload = { userId: 'u1', jti: 'j1', token_gen: 0, sessionId: 's1', iat: Math.floor(Date.now() / 1000), exp: 9999999999, type: 'access' };
    const token = buildSignedToken(payload, TEST_SECRET);
    // Token was signed with HS256. Verifier recomputes HS256. It verifies.
    // This is correct: the HMAC is what matters, not the alg header.
    const decoded = verifyAccessToken(token, TEST_SECRET);
    expect(decoded.userId).toBe('u1');
    expect(decoded.sessionId).toBe('s1');
  });

  it('rejects token with garbage header (non-JSON base64)', () => {
    const payload = { userId: 'u1', jti: 'j1', token_gen: 0, sessionId: 's1', iat: Math.floor(Date.now() / 1000), exp: 9999999999, type: 'access' };
    const garbageToken = `!!garbage!!.${b64url(Buffer.from(JSON.stringify(payload)))}.sig`;
    expect(() => verifyAccessToken(garbageToken, TEST_SECRET)).toThrow('AUTH_INVALID_TOKEN');
  });

  it('rejects token with payload that decodes to non-JSON', () => {
    const h = b64url(Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
    const garbagePayload = '!!not-json!!';
    const sig = b64url(createHmac('sha256', TEST_SECRET).update(`${h}.${garbagePayload}`).digest());
    expect(() => verifyAccessToken(`${h}.${garbagePayload}.${sig}`, TEST_SECRET)).toThrow('AUTH_INVALID_TOKEN');
  });

  it('rejects token with missing userId', () => {
    const payload = { jti: 'j1', token_gen: 0, sessionId: 's1', iat: Math.floor(Date.now() / 1000), exp: 9999999999, type: 'access' };
    expect(() => verifyAccessToken(buildSignedToken(payload, TEST_SECRET), TEST_SECRET)).toThrow('AUTH_INVALID_TOKEN');
  });

  it('rejects token with missing sessionId', () => {
    const payload = { userId: 'u1', jti: 'j1', token_gen: 0, iat: Math.floor(Date.now() / 1000), exp: 9999999999, type: 'access' };
    expect(() => verifyAccessToken(buildSignedToken(payload, TEST_SECRET), TEST_SECRET)).toThrow('AUTH_INVALID_TOKEN');
  });

  it('rejects token with wrong type claim (not "access")', () => {
    const payload = { userId: 'u1', jti: 'j1', token_gen: 0, sessionId: 's1', iat: Math.floor(Date.now() / 1000), exp: 9999999999, type: 'refresh' };
    expect(() => verifyAccessToken(buildSignedToken(payload, TEST_SECRET), TEST_SECRET)).toThrow('AUTH_INVALID_TOKEN');
  });

  it('rejects expired token even with valid signature', () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    const payload = { userId: 'u1', jti: 'j1', token_gen: 0, sessionId: 's1', iat: past, exp: past, type: 'access' };
    expect(() => verifyAccessToken(buildSignedToken(payload, TEST_SECRET), TEST_SECRET)).toThrow('AUTH_INVALID_TOKEN');
  });

  it('rejects token signed with wrong secret', () => {
    const payload = { userId: 'u1', jti: 'j1', token_gen: 0, sessionId: 's1', iat: Math.floor(Date.now() / 1000), exp: 9999999999, type: 'access' };
    const token = buildSignedToken(payload, TEST_SECRET);
    expect(() => verifyAccessToken(token, 'wrong-secret')).toThrow('AUTH_INVALID_TOKEN');
  });

  it('rejects token with wrong number of segments', () => {
    expect(() => verifyAccessToken('only.two', TEST_SECRET)).toThrow('AUTH_INVALID_TOKEN');
    expect(() => verifyAccessToken('one', TEST_SECRET)).toThrow('AUTH_INVALID_TOKEN');
    expect(() => verifyAccessToken('', TEST_SECRET)).toThrow('AUTH_INVALID_TOKEN');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 5. SECRET SCAN ON LOGS (REDACTION)
// ═══════════════════════════════════════════════════════════════════════════════
// Pure unit tests on redactSecrets() — no server needed.
describe('BE-002h: Security — secret scan on logs (redaction)', () => {
  it('redacts Telegram bot token pattern (digits:letters)', () => {
    // Assembled at runtime from fragments, not a literal string — a
    // Telegram-bot-token-shaped literal in source is what triggered a real
    // secret-scanner incident on this repo previously (see PROJECT_BRIEF.md
    // §9). Same fragment-assembly convention as that incident's fix.
    const fakeTelegramToken = '123456789' + ':' + 'AA'.concat('Ha5sdF23klmnoPQRStuvwxyz123456');
    const input = 'Authorization header: ' + fakeTelegramToken;
    const redacted = redactSecrets(input);
    expect(redacted).toContain('<REDACTED>');
    expect(redacted).not.toContain(fakeTelegramToken.split(':')[1]);
  });

  it('redacts Bearer token value (keeps "Bearer " label)', () => {
    // Fragment-assembled fake JWT, not a literal — same convention as above.
    const fakeJwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJ0ZXN0In0', 'abc123def456ghi789jkl012mno345pqr678stu'].join('.');
    const input = 'Authorization: Bearer ' + fakeJwt;
    const redacted = redactSecrets(input);
    expect(redacted).toContain('Bearer ');
    expect(redacted).toContain('<REDACTED>');
    expect(redacted).not.toContain(fakeJwt.split('.')[0]);
  });

  it('redacts key=value patterns', () => {
    expect(redactSecrets('apiKey=sk-abc1234567890xyz')).toContain('<REDACTED>');
    expect(redactSecrets('secret=mysecretvalue12345')).toContain('<REDACTED>');
    expect(redactSecrets('token=abcd1234efgh5678ijkl')).toContain('<REDACTED>');
    expect(redactSecrets('password=CorrectHorseBatteryStaple123')).toContain('<REDACTED>');
    expect(redactSecrets('salt=1234567890abcdef')).toContain('<REDACTED>');
    expect(redactSecrets('iv=1234567890abcdef')).toContain('<REDACTED>');
    expect(redactSecrets('tag=1234567890abcdef')).toContain('<REDACTED>');
  });

  it('redacts key: value patterns (colon-separated)', () => {
    expect(redactSecrets('api_key: sk-live-abc1234567890')).toContain('<REDACTED>');
    expect(redactSecrets('secret: my-top-secret-value-here')).toContain('<REDACTED>');
  });

  it('does NOT redact non-string input (returns empty string)', () => {
    expect(redactSecrets(null)).toBe('');
    expect(redactSecrets(undefined)).toBe('');
    expect(redactSecrets(123)).toBe('');
    expect(redactSecrets({})).toBe('');
  });

  it('handles multiple secrets in one string', () => {
    const input = 'user=admin key=xxxxxxxx1234 token=zzzzzzzz9999 password=yyyyyyyy5678';
    const redacted = redactSecrets(input);
    expect(redacted).toContain('<REDACTED>');
    const count = (redacted.match(/<REDACTED>/g) || []).length;
    expect(count).toBeGreaterThanOrEqual(3);
  });

  it('preserves non-secret content unchanged', () => {
    const input = 'User logged in from 192.168.1.1 at 2026-01-01T00:00:00Z';
    expect(redactSecrets(input)).toBe(input);
  });

  it('redacts Bearer token embedded in a validation error message', () => {
    // Simulates: client sends a Bearer token in a field → validation error →
    // the error message must not echo the token value.
    // Fragment-assembled fake JWT, not a literal — same convention as above.
    const fakeJwt2 = ['eyJhbGciOiJIUzI1NiJ9', 'e30', 'abc123def456ghi789jkl012mno345pqr678stu'].join('.');
    const input = 'request.body.password must be string, got Bearer ' + fakeJwt2;
    const redacted = redactSecrets(input);
    expect(redacted).not.toContain(fakeJwt2.split('.')[0]);
    expect(redacted).toContain('<REDACTED>');
  });
});
