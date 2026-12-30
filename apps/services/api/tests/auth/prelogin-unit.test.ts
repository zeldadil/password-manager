/** @fileoverview BE-OPB-4 (t_9a736039) — unit tests for the prelogin building
 * blocks: key loading (prelogin-key.ts), identifier normalization and fake
 * parameter derivation (prelogin.ts, ADR-008 A §3.1.1), fixed-window limiter
 * (ip-rate-limit.ts, A §6.3).
 *
 * Test type: unit (no server, no DB). Each frozen choice is pinned against its
 * nearest alternative: prefix swap, tail vs head truncation, missing
 * lowercase / trim, UTF-8 vs Latin-1 encoding, off-by-one at the limit.
 *
 * AR-4: synthetic keys generated at test time, `.test` identifiers.
 */

import { describe, it, expect } from 'vitest';
import { createHmac, randomBytes } from 'node:crypto';
import {
  loadPreloginFakeKey,
  PRELOGIN_FAKE_KEY_BYTES,
  PRELOGIN_FAKE_KEY_ENV,
} from '../../src/auth/prelogin-key';
import {
  deriveFakePreloginParams,
  normalizeIdentifier,
  pickIdentifiedUser,
  MAX_IDENTIFIER_LENGTH,
  FAKE_SALT_PREFIX,
  FAKE_SECRET_PREFIX,
  PRELOGIN_RATE_LIMIT,
  PRELOGIN_RATE_WINDOW_MS,
} from '../../src/auth/prelogin';
import { createFixedWindowLimiter } from '../../src/auth/ip-rate-limit';

const hmac = (key: Buffer, msg: Buffer) => createHmac('sha256', key).update(msg).digest();
const cat = (prefix: string, id: string, enc: BufferEncoding = 'utf8') =>
  Buffer.concat([Buffer.from(prefix, 'ascii'), Buffer.from(id, enc)]);

describe('BE-OPB-4: loadPreloginFakeKey (A §3.1.1, C §2)', () => {
  it('constants: env name and 32-byte size', () => {
    expect(PRELOGIN_FAKE_KEY_ENV).toBe('PRELOGIN_FAKE_KEY');
    expect(PRELOGIN_FAKE_KEY_BYTES).toBe(32);
  });

  it('valid base64 of 32 bytes → that key, not ephemeral, in every environment', () => {
    const key = randomBytes(32);
    for (const NODE_ENV of ['production', 'test', 'development', undefined]) {
      const got = loadPreloginFakeKey({ NODE_ENV, PRELOGIN_FAKE_KEY: key.toString('base64') });
      expect(got.ephemeral).toBe(false);
      expect(got.key.equals(key)).toBe(true);
    }
  });

  it('production + unset or empty → throws, naming the variable', () => {
    expect(() => loadPreloginFakeKey({ NODE_ENV: 'production' })).toThrow(
      'PRELOGIN_FAKE_KEY must be set in production',
    );
    expect(() => loadPreloginFakeKey({ NODE_ENV: 'production', PRELOGIN_FAKE_KEY: '' })).toThrow(
      'PRELOGIN_FAKE_KEY must be set in production',
    );
  });

  it('non-production + unset → random 32-byte key per call, flagged ephemeral', () => {
    const a = loadPreloginFakeKey({ NODE_ENV: 'test' });
    const b = loadPreloginFakeKey({});
    expect(a.ephemeral).toBe(true);
    expect(b.ephemeral).toBe(true);
    expect(a.key).toHaveLength(32);
    expect(a.key.equals(b.key)).toBe(false);
  });

  it('non-canonical base64 (non-zero trailing bits) is refused', () => {
    const canonical = randomBytes(32).toString('base64'); // 43 chars + "="
    // The 43rd char carries 2 unused low bits; flip them on.
    const last = canonical[42]!;
    // Standard base64 alphabet: first char of the encoding of byte (i << 2) is alphabet[i].
    const alphabet = Array.from({ length: 64 }, (_, i) => Buffer.from([i << 2]).toString('base64')[0]).join('');
    const idx = alphabet.indexOf(last);
    const tweaked = `${canonical.slice(0, 42)}${alphabet[(idx & ~3) | ((idx & 3) ^ 1)]}=`;
    expect(Buffer.from(tweaked, 'base64').equals(Buffer.from(canonical, 'base64'))).toBe(true);
    expect(() => loadPreloginFakeKey({ PRELOGIN_FAKE_KEY: tweaked })).toThrow(/exactly 32 bytes/);
  });

  it.each([
    ['31 bytes', randomBytes(31).toString('base64')],
    ['33 bytes', randomBytes(33).toString('base64')],
    ['64 hex chars', randomBytes(32).toString('hex')],
    ['base64url, unpadded', randomBytes(32).toString('base64url')],
    ['surrounding whitespace', ` ${randomBytes(32).toString('base64')} `],
  ])('malformed (%s) → throws without echoing the value', (_l, value) => {
    for (const NODE_ENV of ['production', 'development']) {
      let msg = '';
      try {
        loadPreloginFakeKey({ NODE_ENV, PRELOGIN_FAKE_KEY: value });
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg).toMatch(/exactly 32 bytes/);
      expect(msg).not.toContain(value.trim());
    }
  });
});

describe('BE-OPB-4: normalizeIdentifier (A §3.1.1: lowercased and trimmed)', () => {
  it.each([
    ['User@Example.test', 'user@example.test'],
    ['  user@example.test\t\n', 'user@example.test'],
    ['  MixedCase  ', 'mixedcase'],
    ['inner space@example.test', 'inner space@example.test'],
    // t_b14f6627: no Unicode normalization on top (A §3.1.1). U+FB01 is kept
    // (NFKC would fold it to "fi"); e + U+0301 stays decomposed (NFC would
    // compose it to U+00E9).
    ['  \uFB01Le@Example.TEST ', '\uFB01le@example.test'],
    ['Jose\u0301@example.test', 'jose\u0301@example.test'],
  ])('%j → %j', (input, expected) => {
    expect(normalizeIdentifier(input)).toBe(expected);
  });

  it('t_b14f6627: the result is exactly trim().toLowerCase(), never an NFC/NFKC form', () => {
    const cases: Array<[string, 'NFC' | 'NFKC']> = [
      ['\uFB01le@example.test', 'NFKC'],
      ['jose\u0301@example.test', 'NFC'],
      ['jose\u0301@example.test', 'NFKC'],
    ];
    for (const [input, form] of cases) {
      const got = normalizeIdentifier(input);
      expect(got).toBe(input.trim().toLowerCase());
      expect(got, `${form} must not be applied`).not.toBe(input.trim().toLowerCase().normalize(form));
    }
  });
});

describe('t_b14f6627: MAX_IDENTIFIER_LENGTH', () => {
  it('is 320 (anti-abuse bound shared by prelogin, unlock and change-password)', () => {
    expect(MAX_IDENTIFIER_LENGTH).toBe(320);
  });
});

describe('t_b14f6627: pickIdentifiedUser — the email match wins (A §3.2 step 1)', () => {
  const victim = { id: 'victim', email: 'vic@example.test', username: 'victim' };
  const squatter = { id: 'squatter', email: 'atk@example.test', username: 'vic@example.test' };

  it('returns the email owner whatever the row order', () => {
    expect(pickIdentifiedUser([victim, squatter], 'vic@example.test')).toBe(victim);
    expect(pickIdentifiedUser([squatter, victim], 'vic@example.test')).toBe(victim);
  });

  it('falls back to the single username match; undefined when nothing matched', () => {
    expect(pickIdentifiedUser([victim], 'victim')).toBe(victim);
    expect(pickIdentifiedUser([], 'nobody@example.test')).toBeUndefined();
  });
});

describe('BE-OPB-4: deriveFakePreloginParams (A §3.1.1)', () => {
  const key = randomBytes(32);
  const id = 'user@example.test';

  it('prefixes are the frozen ASCII strings', () => {
    expect(FAKE_SALT_PREFIX).toBe('pm-v1/fake-salt/');
    expect(FAKE_SECRET_PREFIX).toBe('pm-v1/fake-secret/');
  });

  it('salt = HMAC(key, "pm-v1/fake-salt/" || id)[0..15]; secret = HMAC(key, "pm-v1/fake-secret/" || id)[0..31]', () => {
    const got = deriveFakePreloginParams(key, id);
    expect(got.salt).toHaveLength(16);
    expect(got.verifierSecret).toHaveLength(32);
    expect(got.salt.equals(hmac(key, cat('pm-v1/fake-salt/', id)).subarray(0, 16))).toBe(true);
    expect(got.verifierSecret.equals(hmac(key, cat('pm-v1/fake-secret/', id)))).toBe(true);
  });

  it('nearest alternatives do not match: swapped prefixes, tail truncation, key/message swap', () => {
    const got = deriveFakePreloginParams(key, id);
    expect(got.salt.equals(hmac(key, cat('pm-v1/fake-secret/', id)).subarray(0, 16))).toBe(false);
    expect(got.verifierSecret.equals(hmac(key, cat('pm-v1/fake-salt/', id)))).toBe(false);
    expect(got.salt.equals(hmac(key, cat('pm-v1/fake-salt/', id)).subarray(16, 32))).toBe(false);
    expect(got.salt.equals(hmac(cat('pm-v1/fake-salt/', id), key).subarray(0, 16))).toBe(false);
  });

  it('deterministic for the same key and identifier; differs with key or identifier', () => {
    const a = deriveFakePreloginParams(key, id);
    const b = deriveFakePreloginParams(key, id);
    expect(a.salt.equals(b.salt) && a.verifierSecret.equals(b.verifierSecret)).toBe(true);
    const otherKey = deriveFakePreloginParams(randomBytes(32), id);
    expect(otherKey.salt.equals(a.salt)).toBe(false);
    const otherId = deriveFakePreloginParams(key, 'user2@example.test');
    expect(otherId.salt.equals(a.salt)).toBe(false);
    expect(otherId.verifierSecret.equals(a.verifierSecret)).toBe(false);
  });

  it('the identifier is fed as UTF-8 (not Latin-1)', () => {
    const uid = 'jos\u00e9@example.test';
    const got = deriveFakePreloginParams(key, uid);
    expect(got.salt.equals(hmac(key, cat('pm-v1/fake-salt/', uid, 'utf8')).subarray(0, 16))).toBe(true);
    expect(got.salt.equals(hmac(key, cat('pm-v1/fake-salt/', uid, 'latin1')).subarray(0, 16))).toBe(false);
  });
});

describe('BE-OPB-4: fixed-window limiter (A §6.3)', () => {
  it('route constants: 20 per 60 000 ms', () => {
    expect(PRELOGIN_RATE_LIMIT).toBe(20);
    expect(PRELOGIN_RATE_WINDOW_MS).toBe(60_000);
  });

  it('allows exactly `limit` hits per window, refuses the next one', () => {
    let t = 1_000_000;
    const lim = createFixedWindowLimiter({ limit: 20, windowMs: 60_000, now: () => t });
    for (let i = 1; i <= 20; i++) expect(lim.hit('a').allowed, `hit ${i}`).toBe(true);
    expect(lim.hit('a').allowed).toBe(false);
    t += 30_000;
    const d = lim.hit('a');
    expect(d.allowed).toBe(false);
    expect(d.retryAfterSec).toBe(30);
  });

  it('window boundary: still refused at windowMs-1, allowed again at windowMs', () => {
    let t = 0;
    const lim = createFixedWindowLimiter({ limit: 2, windowMs: 60_000, now: () => t });
    lim.hit('a');
    lim.hit('a');
    t = 59_999;
    expect(lim.hit('a').allowed).toBe(false);
    t = 60_000;
    expect(lim.hit('a').allowed).toBe(true);
    expect(lim.hit('a').allowed).toBe(true);
    expect(lim.hit('a').allowed).toBe(false);
  });

  it('a key resets after its own window even when no sweep has run since', () => {
    let t = 0;
    const lim = createFixedWindowLimiter({ limit: 1, windowMs: 60_000, now: () => t });
    t = 30_000;
    expect(lim.hit('a').allowed).toBe(true); // window for "a": [30 000, 90 000)
    t = 60_000;
    lim.hit('b'); // sweep runs here; "a" is still inside its window and stays
    t = 89_999;
    expect(lim.hit('a').allowed).toBe(false);
    t = 90_000; // no sweep (last one at 60 000): the reset must come from the window check
    expect(lim.hit('a').allowed).toBe(true);
  });

  it('keys are independent', () => {
    const lim = createFixedWindowLimiter({ limit: 1, windowMs: 60_000, now: () => 0 });
    expect(lim.hit('192.0.2.1').allowed).toBe(true);
    expect(lim.hit('192.0.2.1').allowed).toBe(false);
    expect(lim.hit('192.0.2.2').allowed).toBe(true);
  });

  it('expired windows are swept (memory stays bounded to recent keys)', () => {
    let t = 0;
    const lim = createFixedWindowLimiter({ limit: 5, windowMs: 60_000, now: () => t });
    for (let i = 0; i < 100; i++) lim.hit(`192.0.2.${i}`);
    expect(lim.size()).toBe(100);
    t = 120_000;
    lim.hit('198.51.100.1');
    expect(lim.size()).toBe(1);
  });

  it('retryAfterSec is at least 1 and at most the window', () => {
    let t = 0;
    const lim = createFixedWindowLimiter({ limit: 1, windowMs: 60_000, now: () => t });
    lim.hit('a');
    expect(lim.hit('a').retryAfterSec).toBe(60);
    t = 59_999;
    expect(lim.hit('a').retryAfterSec).toBe(1);
  });
});
