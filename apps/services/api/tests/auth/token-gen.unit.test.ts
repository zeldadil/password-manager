/** @fileoverview token_gen in access JWTs and refresh tokens — unit tests
 * (BE-OPB-6, t_b3c518e5; ADR-008 Part B §5, Part C §9).
 *
 * Test type: unit (pure helpers of src/auth/jwt.ts, no server, no DB).
 *
 * Covers:
 *   - every access JWT carries `jti` (unique per token) + `token_gen`;
 *   - verifyAccessToken fails closed on a token without `token_gen` or `jti`,
 *     or with a `token_gen` that is not a non-negative integer — such a token
 *     is never read as generation 0;
 *   - signAccessToken / generateRefreshToken refuse an invalid generation;
 *   - refresh tokens are `<token_gen>.<64 hex>`; refreshTokenGen parses only
 *     that canonical shape (a pre-BE-OPB-6 bare-hex token yields null).
 *
 * The rejection of OLD tokens after a password change is an integration
 * property, covered in tests/auth/token-gen.test.ts.
 */

import { describe, it, expect } from 'vitest';
import './test-env';
import { createHmac, randomBytes } from 'node:crypto';
import {
  signAccessToken,
  verifyAccessToken,
  generateRefreshToken,
  refreshTokenGen,
  isTokenGen,
} from '../../src/auth/jwt';

const HMAC_FIXTURE = 'test-signing-value-opb6';

const b64url = (buf: Buffer) => buf.toString('base64url');

function signRaw(payload: Record<string, unknown>): string {
  const h = b64url(Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const p = b64url(Buffer.from(JSON.stringify(payload)));
  const sig = b64url(createHmac('sha256', HMAC_FIXTURE).update(`${h}.${p}`).digest());
  return `${h}.${p}.${sig}`;
}

function decodePayload(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf-8'));
}

const now = () => Math.floor(Date.now() / 1000);
const base = () => ({ userId: 'u1', sessionId: 's1', jti: 'j1', token_gen: 0, iat: now(), exp: now() + 900, type: 'access' });

describe('BE-OPB-6: token_gen + jti in access JWTs (B §5)', () => {
  it('signAccessToken puts token_gen and a jti in the payload; verify returns them', () => {
    const token = signAccessToken('u1', HMAC_FIXTURE, 900, 's1', 7);
    const payload = decodePayload(token);
    expect(payload.token_gen).toBe(7);
    expect(typeof payload.jti).toBe('string');
    const decoded = verifyAccessToken(token, HMAC_FIXTURE);
    expect(decoded.tokenGen).toBe(7);
    expect(decoded.jti).toBe(payload.jti);
  });

  it('jti is unique per token, even for the same user/session/second', () => {
    const jtis = new Set<unknown>();
    for (let i = 0; i < 50; i++) jtis.add(decodePayload(signAccessToken('u1', HMAC_FIXTURE, 900, 's1', 0)).jti);
    expect(jtis.size).toBe(50);
  });

  it('accepts a correctly signed token with token_gen 0', () => {
    expect(verifyAccessToken(signRaw(base()), HMAC_FIXTURE).tokenGen).toBe(0);
  });

  it('rejects a correctly signed token WITHOUT token_gen (fail closed, not generation 0)', () => {
    const { token_gen: _omit, ...payload } = base();
    expect(() => verifyAccessToken(signRaw(payload), HMAC_FIXTURE)).toThrow('AUTH_INVALID_TOKEN');
  });

  it('rejects a correctly signed token WITHOUT jti', () => {
    const { jti: _omit, ...payload } = base();
    expect(() => verifyAccessToken(signRaw(payload), HMAC_FIXTURE)).toThrow('AUTH_INVALID_TOKEN');
  });

  it.each([
    ['negative', -1],
    ['fractional', 1.5],
    ['string', '0'],
    ['null', null],
    ['unsafe integer', Number.MAX_SAFE_INTEGER + 1],
    ['boolean', false],
  ])('rejects a correctly signed token with a %s token_gen', (_label, value) => {
    expect(() => verifyAccessToken(signRaw({ ...base(), token_gen: value }), HMAC_FIXTURE)).toThrow(
      'AUTH_INVALID_TOKEN',
    );
  });

  it('signAccessToken refuses an invalid generation instead of signing it', () => {
    expect(() => signAccessToken('u1', HMAC_FIXTURE, 900, 's1', -1)).toThrow();
    expect(() => signAccessToken('u1', HMAC_FIXTURE, 900, 's1', 0.5)).toThrow();
    expect(() => signAccessToken('u1', HMAC_FIXTURE, 900, 's1', Number.NaN)).toThrow();
  });

  it('isTokenGen accepts exactly the non-negative safe integers', () => {
    expect([0, 1, 42, Number.MAX_SAFE_INTEGER].every(isTokenGen)).toBe(true);
    expect([-1, 0.1, Number.NaN, Infinity, '1', null, undefined].some(isTokenGen)).toBe(false);
  });
});

describe('BE-OPB-6: token_gen in refresh tokens (B §5)', () => {
  it('generateRefreshToken(n) is "<n>.<64 lowercase hex>" and refreshTokenGen reads n back', () => {
    for (const gen of [0, 1, 9, 10, 123456]) {
      const token: string = generateRefreshToken(gen);
      expect(token).toMatch(new RegExp(`^${gen}\\.[0-9a-f]{64}$`));
      expect(refreshTokenGen(token)).toBe(gen);
    }
  });

  it('generateRefreshToken refuses an invalid generation', () => {
    expect(() => generateRefreshToken(-1)).toThrow();
    expect(() => generateRefreshToken(2.5)).toThrow();
  });

  it('refreshTokenGen returns null for a pre-BE-OPB-6 bare-hex token', () => {
    expect(refreshTokenGen(randomBytes(32).toString('hex'))).toBeNull();
  });

  it.each([
    ['leading zero', `01.${'a'.repeat(64)}`],
    ['negative', `-1.${'a'.repeat(64)}`],
    ['plus sign', `+1.${'a'.repeat(64)}`],
    ['short random part', `0.${'a'.repeat(63)}`],
    ['long random part', `0.${'a'.repeat(65)}`],
    ['uppercase hex', `0.${'A'.repeat(64)}`],
    ['two dots', `0.0.${'a'.repeat(64)}`],
    ['empty generation', `.${'a'.repeat(64)}`],
    ['empty string', ''],
  ])('refreshTokenGen returns null for a non-canonical token (%s)', (_label, token) => {
    expect(refreshTokenGen(token)).toBeNull();
  });
});
