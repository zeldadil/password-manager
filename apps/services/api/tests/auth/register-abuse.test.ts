/** @fileoverview t_527182b2 — abuse controls on POST /auth/register
 * (security review t_72879f5b, gap "register enumerable, unlimited, open to
 * the LAN"; decision by architect on the card).
 *
 * Test types: integration (real Fastify server from createServer(), real
 * migrated SQLite DB, real Fastify `trustProxy` resolution) and unit
 * (REGISTRATION_ENABLED parser).
 *
 *   AC1 — per-client-IP limit, same mechanism and key as prelogin (A §6.3,
 *         C §11): requests 1..20 pass, the 21st → 429 + Retry-After + ADR-004
 *         envelope, no row written; every outcome counts (201, 400, 409), so
 *         the 409 enumeration is bounded; checked before the body is parsed;
 *         per IP; window resets after 60 s; separate budget from prelogin;
 *         TRUST_PROXY: two XFF clients behind a listed proxy get two buckets,
 *         a forged leftmost XFF entry does not escape the bucket, an unlisted
 *         socket's XFF is ignored.
 *   AC2 — REGISTRATION_ENABLED: unset/empty/true → open; false → generic 403
 *         (standard message, no reason) for every request, before the body is
 *         parsed, no row written; other routes unaffected; any other value →
 *         createServer() throws without echoing the value.
 *   AC3 — the 409 is kept (decision): a duplicate email still gets 409 under
 *         the limit.
 *
 * AR-4: synthetic data only — random register bodies, `.test` domains,
 * RFC 5737 addresses.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import './test-env';
import { randomBytes } from 'node:crypto';
import { createTestServer, type TestServer } from '../helpers/test-server';
import { syntheticAccount, syntheticRegisterBody } from '../helpers/pm-v1-register';
import { nextClientIp } from '../helpers/client-ip';
import { REGISTER_RATE_LIMIT, REGISTER_RATE_WINDOW_MS } from '../../src/auth/register';
import {
  parseRegistrationEnabled,
  REGISTRATION_ENABLED_ENV,
} from '../../src/auth/registration-config';

const LIMIT = 20;
const PROXY = '203.0.113.10';

const saved = {
  registration: process.env[REGISTRATION_ENABLED_ENV],
  trust: process.env.TRUST_PROXY,
};
function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

let current: TestServer | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await current?.close();
  current = undefined;
  restore(REGISTRATION_ENABLED_ENV, saved.registration);
  restore('TRUST_PROXY', saved.trust);
});

async function serverWith(
  env: { registration?: string; trust?: string } = {},
  logLines?: string[],
): Promise<TestServer> {
  restore(REGISTRATION_ENABLED_ENV, env.registration);
  restore('TRUST_PROXY', env.trust);
  const logger = logLines
    ? { level: 'trace', stream: { write: (m: string) => void logLines.push(m) } }
    : false;
  current = await createTestServer('pm-t527182b2-', { logger });
  return current;
}

let seq = 0;
function identity(prefix = 'abuse') {
  seq += 1;
  return { email: `${prefix}${seq}@example.test`, username: `${prefix}u${seq}` };
}

function register(
  t: TestServer,
  payload: unknown,
  ip: string,
  extra: { headers?: Record<string, string>; raw?: string } = {},
) {
  return t.server.inject({
    method: 'POST',
    url: '/auth/register',
    remoteAddress: ip,
    headers: extra.raw !== undefined ? { 'content-type': 'application/json', ...extra.headers } : extra.headers,
    payload: extra.raw !== undefined ? extra.raw : (payload as object),
  });
}

function userCount(t: TestServer): number {
  return (t.db.$client.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
}

type Envelope = { header: { code: number }; body: { errors: Array<{ code: string; message: string }> } };

// ─── AC1 — per-IP rate limit ────────────────────────────────────────────────

describe('t_527182b2 AC1: POST /auth/register — 20/min per client IP', () => {
  it('the exported limit is the prelogin one (20 per 60 s)', () => {
    expect(REGISTER_RATE_LIMIT).toBe(LIMIT);
    expect(REGISTER_RATE_WINDOW_MS).toBe(60_000);
  });

  it('requests 1..20 → 201, 21st (valid body) → 429 + Retry-After + envelope, no row written', async () => {
    const t = await serverWith();
    const ip = nextClientIp();
    for (let i = 1; i <= LIMIT; i++) {
      const res = await register(t, syntheticRegisterBody(identity()), ip);
      expect(res.statusCode, `request ${i}`).toBe(201);
    }
    expect(userCount(t)).toBe(LIMIT);

    const res = await register(t, syntheticRegisterBody(identity()), ip);
    expect(res.statusCode).toBe(429);
    const retryAfter = Number(res.headers['retry-after']);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    const body = res.json() as Envelope;
    expect(body.header.code).toBe(429);
    expect(body.body.errors[0]!.code).toBe('RATE_LIMITED');
    expect(userCount(t)).toBe(LIMIT);
  });

  it('409s count too: 20 duplicate-email probes, then 429 with no account hint (enumeration bounded)', async () => {
    const t = await serverWith();
    const victim = identity('victim');
    expect((await register(t, syntheticRegisterBody(victim), nextClientIp())).statusCode).toBe(201);

    const attacker = nextClientIp();
    for (let i = 1; i <= LIMIT; i++) {
      const probe = syntheticRegisterBody({ email: victim.email, username: `probe${seq}x${i}` });
      // AC3: the 409 is kept while under the limit.
      expect((await register(t, probe, attacker)).statusCode, `probe ${i}`).toBe(409);
    }
    const res = await register(t, syntheticRegisterBody({ email: victim.email, username: 'probelast' }), attacker);
    expect(res.statusCode).toBe(429);
    expect(res.body).not.toMatch(/already exists|already taken/i);
  });

  it('400s count too, and the limit is checked before the body is parsed', async () => {
    const t = await serverWith();
    const ip = nextClientIp();
    for (let i = 1; i <= LIMIT; i++) {
      expect((await register(t, {}, ip)).statusCode, `request ${i}`).toBe(400);
    }
    // Malformed JSON would be a 400 if the body were parsed first.
    expect((await register(t, undefined, ip, { raw: 'not json' })).statusCode).toBe(429);
  });

  it('per IP: another address is unaffected', async () => {
    const t = await serverWith();
    const blocked = nextClientIp();
    for (let i = 0; i < LIMIT; i++) await register(t, {}, blocked);
    expect((await register(t, {}, blocked)).statusCode).toBe(429);
    expect((await register(t, syntheticRegisterBody(identity()), nextClientIp())).statusCode).toBe(201);
  });

  it('the window resets after one minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t = await serverWith();
    const ip = nextClientIp();
    for (let i = 0; i < LIMIT; i++) await register(t, {}, ip);
    expect((await register(t, {}, ip)).statusCode).toBe(429);
    vi.setSystemTime(Date.now() + REGISTER_RATE_WINDOW_MS + 1_000);
    expect((await register(t, syntheticRegisterBody(identity()), ip)).statusCode).toBe(201);
  });

  it('separate budget from prelogin, in both directions', async () => {
    const t = await serverWith();
    const prelogin = (ip: string) =>
      t.server.inject({
        method: 'POST',
        url: '/auth/prelogin',
        payload: { identifier: 'budget@example.test' },
        remoteAddress: ip,
      });

    const a = nextClientIp();
    for (let i = 0; i < LIMIT; i++) await register(t, {}, a);
    expect((await register(t, {}, a)).statusCode).toBe(429);
    expect((await prelogin(a)).statusCode).toBe(200);

    const b = nextClientIp();
    for (let i = 0; i < LIMIT; i++) expect((await prelogin(b)).statusCode).toBe(200);
    expect((await prelogin(b)).statusCode).toBe(429);
    expect((await register(t, syntheticRegisterBody(identity()), b)).statusCode).toBe(201);
  });

  it('TRUST_PROXY: two X-Forwarded-For clients behind a listed proxy get two buckets', async () => {
    const t = await serverWith({ trust: PROXY });
    const xff = (client: string) => ({ headers: { 'x-forwarded-for': client } });
    for (let i = 0; i < LIMIT; i++) await register(t, {}, PROXY, xff('198.51.100.7'));
    expect((await register(t, {}, PROXY, xff('198.51.100.7'))).statusCode).toBe(429);
    // A forged leftmost entry does not move the client to a fresh bucket.
    expect((await register(t, {}, PROXY, xff('192.0.2.99, 198.51.100.7'))).statusCode).toBe(429);
    // Another real client behind the same proxy is unaffected.
    expect(
      (await register(t, syntheticRegisterBody(identity()), PROXY, xff('198.51.100.8'))).statusCode,
    ).toBe(201);
  });

  it('same bucket key as prelogin: two IPv6 addresses of one /64 share a bucket, another /64 does not', async () => {
    const t = await serverWith();
    for (let i = 0; i < LIMIT; i++) await register(t, {}, `2001:db8:527:1::${(i + 1).toString(16)}`);
    expect((await register(t, {}, '2001:db8:527:1::ffff')).statusCode).toBe(429);
    expect((await register(t, syntheticRegisterBody(identity()), '2001:db8:527:2::1')).statusCode).toBe(201);
  });

  it('without TRUST_PROXY a forged X-Forwarded-For is ignored (one bucket per socket)', async () => {
    const t = await serverWith();
    const socket = nextClientIp();
    for (let i = 0; i < LIMIT; i++) {
      await register(t, {}, socket, { headers: { 'x-forwarded-for': `198.51.100.${i + 1}` } });
    }
    const res = await register(t, {}, socket, { headers: { 'x-forwarded-for': '198.51.100.200' } });
    expect(res.statusCode).toBe(429);
  });

  it('a throttled valid registration never writes its authProof to the logs', async () => {
    const logLines: string[] = [];
    const t = await serverWith({}, logLines);
    const ip = nextClientIp();
    for (let i = 0; i < LIMIT; i++) await register(t, {}, ip);
    const body = syntheticRegisterBody(identity());
    expect((await register(t, body, ip)).statusCode).toBe(429);
    expect(logLines.length).toBeGreaterThan(0);
    expect(logLines.join('\n')).not.toContain(body.authProof);
  });
});

// ─── AC2 — REGISTRATION_ENABLED ─────────────────────────────────────────────

describe('t_527182b2 AC2: REGISTRATION_ENABLED parser', () => {
  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['blank', '  '],
    ['true', 'true'],
    ['TRUE', 'TRUE'],
    ['padded True', ' True '],
  ])('%s → open', (_label, raw) => {
    expect(parseRegistrationEnabled(raw)).toBe(true);
  });

  it.each([
    ['false', 'false'],
    ['FALSE', 'FALSE'],
    ['padded False', ' False '],
  ])('%s → closed', (_label, raw) => {
    expect(parseRegistrationEnabled(raw)).toBe(false);
  });

  it.each(['flase', '0', '1', 'no', 'yes', 'off', 'disabled', 'false,true'])(
    "'%s' → throws, naming the variable but not echoing the value",
    (raw) => {
      let message = '';
      try {
        parseRegistrationEnabled(raw);
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toContain(REGISTRATION_ENABLED_ENV);
      expect(message).not.toContain(`'${raw}'`);
    },
  );
});

describe('t_527182b2 AC2: REGISTRATION_ENABLED on the server', () => {
  it('unset → registration open (201)', async () => {
    const t = await serverWith({ registration: undefined });
    expect((await register(t, syntheticRegisterBody(identity()), nextClientIp())).statusCode).toBe(201);
  });

  it('true → registration open (201)', async () => {
    const t = await serverWith({ registration: 'true' });
    expect((await register(t, syntheticRegisterBody(identity()), nextClientIp())).statusCode).toBe(201);
  });

  it('false → generic 403 with the standard message, no row written', async () => {
    const t = await serverWith({ registration: 'false' });
    const res = await register(t, syntheticRegisterBody(identity()), nextClientIp());
    expect(res.statusCode).toBe(403);
    const body = res.json() as Envelope;
    expect(body.header.code).toBe(403);
    expect(body.body.errors[0]!.code).toBe('FORBIDDEN');
    expect(body.body.errors[0]!.message).toBe('You do not have permission to access this resource.');
    // No reason given (header.action is the route-derived "CreateRegister").
    expect(res.body).not.toMatch(/disabled|closed|enabled/i);
    expect(userCount(t)).toBe(0);
  });

  it('false → 403 before the body is parsed (malformed JSON, empty body, duplicate email)', async () => {
    const t = await serverWith({ registration: 'false' });
    const ip = nextClientIp();
    expect((await register(t, undefined, ip, { raw: 'not json' })).statusCode).toBe(403);
    expect((await register(t, {}, ip)).statusCode).toBe(403);
    // Many calls from one IP: always 403, never 429 or 409 (no oracle at all).
    for (let i = 0; i < LIMIT + 5; i++) {
      expect((await register(t, syntheticRegisterBody(identity()), ip)).statusCode).toBe(403);
    }
  });

  it('false → existing accounts keep working (prelogin + unlock)', async () => {
    // Each test server owns its DB file: create the account on an open server,
    // then copy its rows into a server started with registration closed.
    const open = await serverWith({ registration: 'true' });
    const account = syntheticAccount(identity('keep'));
    expect((await register(open, account.registerBody, nextClientIp())).statusCode).toBe(201);
    const row = open.db.$client.prepare('SELECT * FROM users WHERE email = ?').get(account.email) as Record<
      string,
      unknown
    >;
    const vault = open.db.$client.prepare('SELECT * FROM vaults WHERE owner_id = ?').get(row.id) as Record<
      string,
      unknown
    >;
    await open.close();
    current = undefined;

    const closed = await serverWith({ registration: 'false' });
    const cols = (r: Record<string, unknown>) => Object.keys(r);
    const insert = (table: string, r: Record<string, unknown>) =>
      closed.db.$client
        .prepare(`INSERT INTO ${table} (${cols(r).join(',')}) VALUES (${cols(r).map(() => '?').join(',')})`)
        .run(...Object.values(r));
    insert('users', row);
    insert('vaults', vault);

    const pre = await closed.server.inject({
      method: 'POST',
      url: '/auth/prelogin',
      payload: { identifier: account.email },
      remoteAddress: nextClientIp(),
    });
    expect(pre.statusCode).toBe(200);
    const unlock = await closed.server.inject({
      method: 'POST',
      url: '/auth/unlock',
      payload: account.unlockBody(),
      remoteAddress: nextClientIp(),
    });
    expect(unlock.statusCode).toBe(200);
    expect((await register(closed, syntheticRegisterBody(identity()), nextClientIp())).statusCode).toBe(403);
  });

  it('an invalid value makes createServer() throw (the API refuses to start)', async () => {
    const marker = `nope${randomBytes(4).toString('hex')}`;
    restore(REGISTRATION_ENABLED_ENV, marker);
    await expect(createTestServer('pm-t527182b2-bad-', { logger: false })).rejects.toThrow(
      REGISTRATION_ENABLED_ENV,
    );
    await expect(createTestServer('pm-t527182b2-bad-', { logger: false })).rejects.not.toThrow(marker);
  });
});
