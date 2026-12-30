/** @fileoverview t_61eb3e4a — ADR-008 C §11 unit tests for src/client-ip.ts.
 *
 *   AC1 — TRUST_PROXY parsing: unset/empty → off; IP and CIDR lists accepted;
 *         `true`, hop counts and malformed entries refused with an explicit error.
 *         t_57e1b6ed: catch-all /0 ranges (0.0.0.0/0, ::/0, any address/0) are
 *         refused like `true`; prefixes ≥ 1 stay accepted. Negative controls:
 *         tests/evidence/t_57e1b6ed/negative-control.{sh,txt}.
 *   AC2 — bucket key: IPv4 as is; IPv4-mapped (dotted or hex) → IPv4; native
 *         IPv6 → /64 prefix (every spelling of one /64 gives one key).
 *
 * AR-4: documentation ranges only (RFC 5737 IPv4, RFC 3849 2001:db8::/32).
 */

import { describe, it, expect } from 'vitest';
import { loadTrustProxy, parseTrustProxy, rateLimitKey, TRUST_PROXY_ENV } from '../src/client-ip';

describe('t_61eb3e4a AC1: parseTrustProxy (C §11)', () => {
  it.each([[undefined], [''], ['   ']])('%j → false (no proxy trusted)', (raw) => {
    expect(parseTrustProxy(raw)).toBe(false);
  });

  it.each([
    ['203.0.113.10', ['203.0.113.10']],
    ['203.0.113.10, 203.0.113.11', ['203.0.113.10', '203.0.113.11']],
    [' 10.0.0.0/8 ,2001:db8::/32,::1 ', ['10.0.0.0/8', '2001:db8::/32', '::1']],
    ['192.0.2.0/24,2001:db8:1::/48', ['192.0.2.0/24', '2001:db8:1::/48']],
    ['198.51.100.7/32,2001:db8::1/128', ['198.51.100.7/32', '2001:db8::1/128']],
  ])('accepts %j', (raw, expected) => {
    expect(parseTrustProxy(raw)).toEqual(expected);
  });

  it.each([['true'], ['TRUE'], [' True '], ['203.0.113.10,true']])("refuses %j ('true')", (raw) => {
    expect(() => parseTrustProxy(raw)).toThrow(/^TRUST_PROXY must not be 'true'/);
  });

  it.each([['1'], ['2'], [' 10 '], ['203.0.113.10, 1']])('refuses %j (hop count)', (raw) => {
    expect(() => parseTrustProxy(raw)).toThrow(/^TRUST_PROXY must not be a hop count/);
  });

  it.each([
    ['loopback'],
    ['false'],
    ['10.0.0.0/33'],
    ['2001:db8::/129'],
    ['10.0.0.0/255.0.0.0'],
    ['10.0.0.0/'],
    ['10.0.0/8'],
    ['proxy.example.test'],
    ['203.0.113.300'],
  ])('refuses %j (not an IP address or CIDR range)', (raw) => {
    expect(() => parseTrustProxy(raw)).toThrow(/^TRUST_PROXY contains an invalid entry/);
  });

  // t_57e1b6ed: a /0 range trusts every address, i.e. the same as 'true'.
  it.each([
    ['0.0.0.0/0'],
    ['::/0'],
    ['10.0.0.0/0'],
    ['2001:db8::/0'],
    ['::ffff:192.0.2.1/0'],
    ['10.0.0.0/00'],
    ['::/000'],
    [' 0.0.0.0/0 '],
    ['203.0.113.10, ::/0'],
  ])('refuses %j (catch-all /0 range)', (raw) => {
    expect(() => parseTrustProxy(raw)).toThrow(/^TRUST_PROXY must not contain a catch-all range \('.+\/0+'\)/);
  });

  it('the catch-all error names the offending entry', () => {
    expect(() => parseTrustProxy('203.0.113.10,10.0.0.0/0')).toThrow("('10.0.0.0/0')");
  });

  it.each([
    ['10.0.0.0/8', ['10.0.0.0/8']],
    ['::1/128', ['::1/128']],
    ['0.0.0.0/1', ['0.0.0.0/1']],
    ['::/1', ['::/1']],
    ['192.0.2.0/10', ['192.0.2.0/10']],
  ])('still accepts %j (prefix > 0)', (raw, expected) => {
    expect(parseTrustProxy(raw)).toEqual(expected);
  });

  it.each([['203.0.113.10,'], [',203.0.113.10'], ['203.0.113.10,,203.0.113.11']])(
    'refuses %j (empty entry)',
    (raw) => {
      expect(() => parseTrustProxy(raw)).toThrow(/^TRUST_PROXY contains an empty entry/);
    },
  );

  it('loadTrustProxy reads the TRUST_PROXY variable of the given environment', () => {
    expect(TRUST_PROXY_ENV).toBe('TRUST_PROXY');
    expect(loadTrustProxy({})).toBe(false);
    expect(loadTrustProxy({ TRUST_PROXY: '203.0.113.10' })).toEqual(['203.0.113.10']);
    expect(() => loadTrustProxy({ TRUST_PROXY: 'true' })).toThrow(/TRUST_PROXY/);
  });
});

describe('t_61eb3e4a AC2: rateLimitKey (C §11)', () => {
  it('IPv4 is keyed as is', () => {
    expect(rateLimitKey('198.51.100.7')).toBe('198.51.100.7');
  });

  it.each([
    ['::ffff:198.51.100.7', '198.51.100.7'],
    ['::FFFF:198.51.100.7', '198.51.100.7'],
    ['::ffff:c633:6407', '198.51.100.7'],
    ['0:0:0:0:0:ffff:c633:6407', '198.51.100.7'],
    ['::ffff:0.0.0.1', '0.0.0.1'],
  ])('IPv4-mapped %s → its IPv4 form %s', (ip, key) => {
    expect(rateLimitKey(ip)).toBe(key);
  });

  it('two IPv4-mapped clients keep two keys (the /64 rule is for native IPv6 only)', () => {
    expect(rateLimitKey('::ffff:198.51.100.21')).not.toBe(rateLimitKey('::ffff:198.51.100.22'));
  });

  it.each([
    ['2001:db8:1:2::1', '2001:db8:1:2::/64'],
    ['2001:db8:1:2:ffff:ffff:ffff:ffff', '2001:db8:1:2::/64'],
    ['2001:0DB8:0001:0002:0000:0000:0000:0009', '2001:db8:1:2::/64'],
    ['2001:db8:1:2::192.0.2.1', '2001:db8:1:2::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['2001:db8::', '2001:db8:0:0::/64'],
    // Only ::ffff:0:0/96 is IPv4-mapped: a non-zero 5th or 4th group before
    // ffff makes it native IPv6 (pins each zero-group conjunct, qa r1 Q1).
    ['::1:ffff:c633:6407', '0:0:0:0::/64'],
    ['0:0:0:1:0:ffff:c633:6407', '0:0:0:1::/64'],
  ])('native IPv6 %s → its /64 prefix %s', (ip, key) => {
    expect(rateLimitKey(ip)).toBe(key);
  });

  it('negative control: addresses in different /64s keep different keys', () => {
    expect(rateLimitKey('2001:db8:1:2::1')).not.toBe(rateLimitKey('2001:db8:1:3::1'));
    expect(rateLimitKey('2001:db8:1:2::1')).not.toBe(rateLimitKey('2001:db9:1:2::1'));
  });

  it('a value that is not an IP literal is keyed as is', () => {
    expect(rateLimitKey('not-an-ip')).toBe('not-an-ip');
    expect(rateLimitKey('')).toBe('');
  });
});
