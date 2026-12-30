/** @fileoverview Client IP behind a reverse proxy — ADR-008 Part C §11
 * (clarifies A §6.3; decision t_801ef085, implementation t_61eb3e4a).
 *
 * Two pieces:
 *
 * 1. `parseTrustProxy` / `loadTrustProxy` — the optional `TRUST_PROXY` setting:
 *    a comma-separated list of the IP addresses or CIDR ranges of the reverse
 *    proxies in front of the API. Unset or empty → `false` (no proxy trusted,
 *    `X-Forwarded-For` ignored). Otherwise the list is handed to Fastify
 *    `trustProxy`, so `request.ip` is the first address NOT owned by a listed
 *    proxy, counted from the right of `X-Forwarded-For` (nearest hop first); the
 *    leftmost, client-controlled entries are never used.
 *
 *    Refused at startup with an explicit error (C §11): the value `true` and hop
 *    counts — with either, any client that reaches the API directly could pick
 *    its own address with a forged header. A CIDR range with a /0 prefix
 *    (`0.0.0.0/0`, `::/0`, or any `address/0`) is refused for the same reason:
 *    it matches every address, so it is `true` in disguise (t_57e1b6ed).
 *    Anything that is not an IP address
 *    or an `address/prefix` CIDR range is refused too (no `loopback`-style
 *    keywords, no dotted netmasks, no empty entries), so a typo never silently
 *    widens or narrows the trusted set.
 *
 * 2. `rateLimitKey` — the per-IP bucket key derived from `request.ip`:
 *    - IPv4 → as is;
 *    - IPv4-mapped IPv6 (`::ffff:0:0/96`, which Node reports for IPv4 clients on
 *      a dual-stack socket), dotted or hex form → converted to its IPv4 form, so
 *      it gets the same bucket as the plain IPv4 address and is NOT merged with
 *      every other IPv4 client by the /64 rule;
 *    - native IPv6 → its /64 prefix, so rotating addresses inside one
 *      allocation does not reset the bucket.
 *    Anything else (not an IP literal) is keyed as is.
 *
 * Nothing here is secret (AR-2 does not apply to proxy addresses); error
 * messages name the variable and the offending entry so an operator can fix it.
 */

import { isIP, isIPv4, isIPv6 } from 'node:net';

/** Environment variable holding the trusted proxy list. */
export const TRUST_PROXY_ENV = 'TRUST_PROXY';

/** `false` = trust no proxy; otherwise the validated list for Fastify. */
export type TrustProxySetting = false | string[];

function refuse(reason: string): Error {
  return new Error(`${TRUST_PROXY_ENV} ${reason}`);
}

function isCidr(entry: string): boolean {
  const slash = entry.indexOf('/');
  if (slash < 0) return false;
  const addr = entry.slice(0, slash);
  const prefix = entry.slice(slash + 1);
  if (!/^\d{1,3}$/.test(prefix)) return false;
  const bits = Number(prefix);
  const family = isIP(addr);
  if (family === 4) return bits <= 32;
  if (family === 6) return bits <= 128;
  return false;
}

/** Validate a raw `TRUST_PROXY` value. Throws on anything C §11 refuses. */
export function parseTrustProxy(raw: string | undefined): TrustProxySetting {
  if (raw === undefined || raw.trim() === '') return false;

  const entries = raw.split(',').map((e) => e.trim());
  for (const entry of entries) {
    if (entry.toLowerCase() === 'true') {
      throw refuse(
        "must not be 'true': that would trust X-Forwarded-For from any client. " +
          'List the IP addresses or CIDR ranges of the reverse proxies instead',
      );
    }
    if (/^\d+$/.test(entry)) {
      throw refuse(
        `must not be a hop count ('${entry}'): a client that reaches the API directly could forge its address. ` +
          'List the IP addresses or CIDR ranges of the reverse proxies instead',
      );
    }
    if (entry === '') {
      throw refuse('contains an empty entry: use a comma-separated list of IP addresses or CIDR ranges');
    }
    if (isIP(entry) === 0 && !isCidr(entry)) {
      throw refuse(`contains an invalid entry ('${entry}'): expected an IP address or a CIDR range (address/prefix)`);
    }
    if (isCidr(entry) && Number(entry.slice(entry.indexOf('/') + 1)) === 0) {
      throw refuse(
        `must not contain a catch-all range ('${entry}'): a /0 prefix matches every address, ` +
          "so it would trust X-Forwarded-For from any client, like 'true'. " +
          'List the IP addresses or CIDR ranges of the reverse proxies instead',
      );
    }
  }
  return entries;
}

/** Read `TRUST_PROXY` from the environment (at call time, like the other
 * startup settings, so tests can change it between servers). */
export function loadTrustProxy(env: NodeJS.ProcessEnv = process.env): TrustProxySetting {
  return parseTrustProxy(env[TRUST_PROXY_ENV]);
}

/** Expand a valid IPv6 literal (zone id already removed) to 8 hextets. */
function ipv6Hextets(addr: string): number[] {
  let s = addr;
  const lastColon = s.lastIndexOf(':');
  const tail = s.slice(lastColon + 1);
  if (tail.includes('.')) {
    // Embedded dotted IPv4 (e.g. ::ffff:192.0.2.1) → two hextets.
    const [a, b, c, d] = tail.split('.').map(Number) as [number, number, number, number];
    s = `${s.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = s.split('::');
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? new Array<string>(8 - head.length - rest.length).fill('0') : [];
  return [...head, ...fill, ...rest].map((h) => parseInt(h, 16));
}

/** C §11 bucket key for the per-IP prelogin limiter, from `request.ip`. */
export function rateLimitKey(ip: string): string {
  if (isIPv4(ip)) return ip;

  const addr = ip.includes('%') ? ip.slice(0, ip.indexOf('%')) : ip;
  if (!isIPv6(addr)) return ip;

  const h = ipv6Hextets(addr);
  const mapped = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff;
  if (mapped) {
    const hi = h[6] as number;
    const lo = h[7] as number;
    return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
  }
  return `${h.slice(0, 4).map((x) => x.toString(16)).join(':')}::/64`;
}
