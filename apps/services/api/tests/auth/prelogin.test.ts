/** @fileoverview BE-OPB-4 (t_9a736039) — POST /auth/prelogin on pm-v1.
 *
 * Normative reference: architecture/adr/ADR-008-auth-protocol-pm-v1.md,
 * Part A §3.1 (request/response), §3.1.1 (stable fake parameters), §6.3
 * (per-IP rate limit); Part C prevails (C §2: preloginFakeKey lifecycle).
 *
 * Test types: integration (real Fastify server + real migrated SQLite DB) and
 * security (no account oracle, no key in logs, fail-closed startup, the limit
 * never touches failed_attempts).
 *
 *   AC1 — 200 in all cases with { salt, kdfParams, verifierSecret }.
 *   AC2 — unknown account: values recomputed independently from the
 *         configured key (identifier lowercased + trimmed), byte-identical
 *         across calls, same shape as a known account; production refuses to
 *         start without the key; the key never reaches the logs.
 *   AC3 — 20 requests/minute per IP, then 429; failed_attempts untouched.
 *
 * AR-4: synthetic data only — keys and register bodies are random bytes
 * generated at test time, `.test` domains, TEST-NET-1 (RFC 5737) addresses.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import './test-env';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from '../../src/schema';
import { createServer } from '../../src/server';
import { setTestDbOverride } from '../../src/db';
import { KDF_PARAMS } from '@password-manager/crypto';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syntheticRegisterBody, type PmV1RegisterBody } from '../helpers/pm-v1-register';

const KEY_ENV = 'PRELOGIN_FAKE_KEY';
const tmpDir = mkdtempSync(join(tmpdir(), 'pm-be-opb4-'));
const dbPath = join(tmpDir, 'test.db');

/** Synthetic server key for this run (never a real deployment key). */
const fakeKey = randomBytes(32);
/** t_44832853: production also refuses to start without the JWT signing variable. */
const SIGNING_ENV = 'JWT_SECRET';
const savedEnv = { key: process.env[KEY_ENV], nodeEnv: process.env.NODE_ENV, signing: process.env[SIGNING_ENV] };

const logLines: string[] = [];
let server: ReturnType<typeof createServer>;
let raw: Database.Database;

let ipSeq = 0;
/** A fresh client address per test, so tests do not share a rate-limit window. */
function freshIp(): string {
  ipSeq += 1;
  return `192.0.2.${ipSeq}`;
}

let idSeq = 0;
function identity(prefix = 'pre') {
  idSeq += 1;
  return { email: `${prefix}${idSeq}@example.test`, username: `${prefix}user${idSeq}` };
}

function prelogin(payload: unknown, ip: string, srv = server) {
  return srv.inject({
    method: 'POST',
    url: '/auth/prelogin',
    payload: payload as object,
    remoteAddress: ip,
  });
}

async function registerUser(): Promise<PmV1RegisterBody> {
  const body = syntheticRegisterBody(identity());
  const res = await server.inject({ method: 'POST', url: '/auth/register', payload: body });
  expect(res.statusCode).toBe(201);
  return body;
}

/** Independent recomputation of A §3.1.1 (literal prefixes, no src import). */
function expectedFake(key: Buffer, identifier: string) {
  const id = Buffer.from(identifier.trim().toLowerCase(), 'utf8');
  const h = (p: string) =>
    createHmac('sha256', key).update(Buffer.concat([Buffer.from(p, 'ascii'), id])).digest();
  return {
    salt: h('pm-v1/fake-salt/').subarray(0, 16).toString('base64'),
    verifierSecret: h('pm-v1/fake-secret/').subarray(0, 32).toString('base64'),
  };
}

function encodings(bytes: Buffer): string[] {
  return [
    bytes.toString('base64'),
    bytes.toString('base64url'),
    bytes.toString('hex'),
    bytes.toString('hex').toUpperCase(),
  ];
}

function userRow(email: string) {
  return raw
    .prepare('SELECT failed_attempts, locked_until, updated_at FROM users WHERE email = ?')
    .get(email) as { failed_attempts: number; locked_until: number | null; updated_at: number };
}

beforeAll(async () => {
  const setupDb = new Database(dbPath);
  setupDb.exec('PRAGMA foreign_keys = ON;');
  migrate(drizzle(setupDb, { schema }), {
    migrationsFolder: `${import.meta.dirname}/../../migrations`,
  });
  setupDb.close();

  raw = new Database(dbPath);
  raw.exec('PRAGMA foreign_keys = ON;');
  setTestDbOverride(drizzle(raw, { schema }));

  process.env[KEY_ENV] = fakeKey.toString('base64');
  server = createServer({
    logger: { level: 'trace', stream: { write: (msg: string) => void logLines.push(msg) } },
  });
  await server.ready();
});

afterEach(() => {
  vi.useRealTimers();
  if (savedEnv.nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = savedEnv.nodeEnv;
  process.env[KEY_ENV] = fakeKey.toString('base64');
  if (savedEnv.signing === undefined) delete process.env[SIGNING_ENV];
  else process.env[SIGNING_ENV] = savedEnv.signing;
});

afterAll(async () => {
  await server.close();
  if (savedEnv.key === undefined) delete process.env[KEY_ENV];
  else process.env[KEY_ENV] = savedEnv.key;
  try {
    rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

// ─── AC1 — 200 in all cases (A §3.1) ─────────────────────────────────────────

describe('BE-OPB-4: POST /auth/prelogin — 200 in all cases (A §3.1)', () => {
  it('known account (by email): 200 with the stored salt, kdfParams and verifierSecret', async () => {
    const reg = await registerUser();
    const res = await prelogin({ identifier: reg.email }, freshIp());

    expect(res.statusCode).toBe(200);
    const body = res.json() as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(['salt', 'kdfParams', 'verifierSecret']);
    expect(body.salt).toBe(reg.salt);
    expect(body.verifierSecret).toBe(reg.verifierSecret);
    expect(body.kdfParams).toEqual(KDF_PARAMS);
  });

  it('known account (by username, mixed case and padded): the same real record', async () => {
    const reg = await registerUser();
    const res = await prelogin({ identifier: `  ${reg.username.toUpperCase()}\t` }, freshIp());

    expect(res.statusCode).toBe(200);
    const { salt, verifierSecret } = reg;
    expect(res.json()).toEqual({ salt, kdfParams: KDF_PARAMS, verifierSecret });
  });

  it('unknown account: 200 with { salt (16 B), kdfParams = KDF_PARAMS, verifierSecret (32 B) }', async () => {
    const res = await prelogin({ identifier: 'nobody@example.test' }, freshIp());

    expect(res.statusCode).toBe(200);
    const body = res.json() as { salt: string; kdfParams: unknown; verifierSecret: string };
    expect(Object.keys(body)).toEqual(['salt', 'kdfParams', 'verifierSecret']);
    expect(Buffer.from(body.salt, 'base64')).toHaveLength(16);
    expect(Buffer.from(body.verifierSecret, 'base64')).toHaveLength(32);
    expect(body.kdfParams).toEqual(KDF_PARAMS);
  });

  it('unknown account: no row is created, nothing else in the DB changes', async () => {
    const before = raw.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
    await prelogin({ identifier: 'ghost@example.test' }, freshIp());
    const after = raw.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
    expect(after.n).toBe(before.n);
  });

  it.each([
    ['identifier missing', {}],
    ['identifier not a string', { identifier: 12345 }],
    ['identifier empty after trimming', { identifier: '   ' }],
    ['identifier longer than 320 characters', { identifier: `${'a'.repeat(310)}@example.test` }],
  ])('malformed body (%s) → ADR-004 400 naming the field, no parameters', async (_label, payload) => {
    const res = await prelogin(payload, freshIp());
    expect(res.statusCode).toBe(400);
    const body = res.json() as { body: { errors: Array<{ field: string }> } };
    expect(body.body.errors[0]!.field).toMatch(/identifier/);
    expect(res.body).not.toContain('salt');
    expect(res.body).not.toContain('verifierSecret');
  });
});

// ─── AC2 — stable fake parameters (A §3.1.1) ─────────────────────────────────

describe('BE-OPB-4: unknown accounts — deterministic fake parameters (A §3.1.1)', () => {
  it('values equal an independent HMAC-SHA256 recomputation from the configured key', async () => {
    const identifier = 'unknown-a@example.test';
    const res = await prelogin({ identifier }, freshIp());
    const body = res.json() as { salt: string; verifierSecret: string };
    expect(body).toMatchObject(expectedFake(fakeKey, identifier));
  });

  it('repeated calls are byte-identical (body and raw payload)', async () => {
    const identifier = 'unknown-b@example.test';
    const ip = freshIp();
    const a = await prelogin({ identifier }, ip);
    const b = await prelogin({ identifier }, ip);
    const c = await prelogin({ identifier }, freshIp());
    expect(b.rawPayload.equals(a.rawPayload)).toBe(true);
    expect(c.rawPayload.equals(a.rawPayload)).toBe(true);
    expect(a.headers['content-length']).toBe(b.headers['content-length']);
  });

  it('identifier is lowercased and trimmed before the HMAC', async () => {
    const ip = freshIp();
    const base = await prelogin({ identifier: 'unknown-c@example.test' }, ip);
    for (const variant of ['Unknown-C@Example.TEST', '  unknown-c@example.test  ', '\tUNKNOWN-C@EXAMPLE.TEST\n']) {
      const res = await prelogin({ identifier: variant }, ip);
      expect(res.body).toBe(base.body);
    }
  });

  it('different identifiers get different fake values (salt and verifierSecret)', async () => {
    const ip = freshIp();
    const a = (await prelogin({ identifier: 'unknown-d1@example.test' }, ip)).json();
    const b = (await prelogin({ identifier: 'unknown-d2@example.test' }, ip)).json();
    expect(a.salt).not.toBe(b.salt);
    expect(a.verifierSecret).not.toBe(b.verifierSecret);
  });

  it('values depend on the key: another key gives other values', async () => {
    const otherKey = randomBytes(32);
    process.env[KEY_ENV] = otherKey.toString('base64');
    const other = createServer({ logger: false });
    await other.ready();
    try {
      const identifier = 'unknown-e@example.test';
      const mine = (await prelogin({ identifier }, freshIp())).json();
      const theirs = (await prelogin({ identifier }, freshIp(), other)).json();
      expect(theirs).toMatchObject(expectedFake(otherKey, identifier));
      expect(theirs.salt).not.toBe(mine.salt);
      expect(theirs.verifierSecret).not.toBe(mine.verifierSecret);
    } finally {
      await other.close();
    }
  });

  it('known and unknown replies have the same shape: keys, order, lengths, headers', async () => {
    const reg = await registerUser();
    const ip = freshIp();
    const known = await prelogin({ identifier: reg.email }, ip);
    // Same identifier length (only the first character differs, and every
    // registered identity starts with "pre"), so the reply length cannot differ.
    const unknownId = `z${reg.email.slice(1)}`;
    const unknown = await prelogin({ identifier: unknownId }, ip);

    expect(known.statusCode).toBe(unknown.statusCode);
    expect(Object.keys(known.headers).sort()).toEqual(Object.keys(unknown.headers).sort());
    expect(known.headers['content-type']).toBe(unknown.headers['content-type']);
    expect(known.headers['content-length']).toBe(unknown.headers['content-length']);

    const shape = (s: string) =>
      s.replace(/"salt":"[A-Za-z0-9+/]{22}=="/, '"salt":S').replace(
        /"verifierSecret":"[A-Za-z0-9+/]{43}="/,
        '"verifierSecret":V',
      );
    expect(shape(known.body)).toBe(shape(unknown.body));
    expect(shape(known.body)).toBe(`{"salt":S,"kdfParams":${JSON.stringify(KDF_PARAMS)},"verifierSecret":V}`);
  });

  it('known account values are not the fake ones (the real record wins)', async () => {
    const reg = await registerUser();
    const res = (await prelogin({ identifier: reg.email }, freshIp())).json();
    const fake = expectedFake(fakeKey, reg.email);
    expect(res.salt).not.toBe(fake.salt);
    expect(res.verifierSecret).not.toBe(fake.verifierSecret);
  });
});

// ─── AC2 — key handling (A §3.1.1: never in the repo, never logged) ──────────

describe('BE-OPB-4: preloginFakeKey configuration and secrecy', () => {
  it('production without the key: createServer() refuses to start', () => {
    process.env.NODE_ENV = 'production';
    delete process.env[KEY_ENV];
    expect(() => createServer({ logger: false })).toThrow(/PRELOGIN_FAKE_KEY must be set in production/);
  });

  it('production with a valid key: the server starts and serves prelogin', async () => {
    process.env.NODE_ENV = 'production';
    const prodKey = randomBytes(32);
    process.env[KEY_ENV] = prodKey.toString('base64');
    // Synthetic, per run (t_44832853: production needs it to start).
    process.env[SIGNING_ENV] = `synthetic-signing-${randomBytes(16).toString('hex')}`;
    const prod = createServer({ logger: false });
    await prod.ready();
    try {
      const res = await prelogin({ identifier: 'prod@example.test' }, freshIp(), prod);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject(expectedFake(prodKey, 'prod@example.test'));
    } finally {
      await prod.close();
    }
  });

  it.each([
    ['31 bytes', () => randomBytes(31).toString('base64')],
    ['33 bytes', () => randomBytes(33).toString('base64')],
    ['hex instead of base64', () => randomBytes(32).toString('hex')],
    ['base64url without padding', () => randomBytes(32).toString('base64url')],
  ])('malformed key (%s): refused in every environment, value not echoed', (_label, make) => {
    const bad = make();
    for (const env of ['production', 'test', 'development']) {
      process.env.NODE_ENV = env;
      process.env[KEY_ENV] = bad;
      let message = '';
      try {
        createServer({ logger: false });
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toMatch(/PRELOGIN_FAKE_KEY must be the standard base64 encoding of exactly 32 bytes/);
      expect(message).not.toContain(bad);
    }
  });

  it('outside production without the key: starts with a warning naming the variable only', async () => {
    process.env.NODE_ENV = 'test';
    delete process.env[KEY_ENV];
    const lines: string[] = [];
    const dev = createServer({ logger: { level: 'warn', stream: { write: (m: string) => void lines.push(m) } } });
    await dev.ready();
    try {
      const ip = freshIp();
      const a = await prelogin({ identifier: 'eph@example.test' }, ip, dev);
      const b = await prelogin({ identifier: 'eph@example.test' }, ip, dev);
      expect(a.statusCode).toBe(200);
      expect(b.body).toBe(a.body); // stable for the process lifetime
      expect(a.json()).not.toMatchObject(expectedFake(fakeKey, 'eph@example.test'));
      expect(lines.join('\n')).toContain('PRELOGIN_FAKE_KEY is not set');
    } finally {
      await dev.close();
    }
  });

  it('logs (trace level, whole capture since startup) never contain the key, the fake values or the identifier', async () => {
    const identifier = 'logcheck@example.test';
    // No reset of logLines: the capture starts before createServer() registers
    // the routes, so a key logged at startup would be caught as well.
    const res = await prelogin({ identifier }, freshIp());
    expect(res.statusCode).toBe(200);
    const { salt, verifierSecret } = res.json() as { salt: string; verifierSecret: string };

    const all = logLines.join('\n');
    expect(logLines.length).toBeGreaterThan(0); // the capture is live
    for (const enc of encodings(fakeKey)) expect(all).not.toContain(enc);
    for (const enc of encodings(Buffer.from(salt, 'base64'))) expect(all).not.toContain(enc);
    for (const enc of encodings(Buffer.from(verifierSecret, 'base64'))) expect(all).not.toContain(enc);
    expect(all).not.toContain(identifier);
  });
});

// ─── AC3 — per-IP rate limit (A §6.3) ────────────────────────────────────────

describe('BE-OPB-4: prelogin rate limit — 20/min per client IP (A §6.3)', () => {
  it('requests 1..20 → 200, 21st → 429 with Retry-After and the ADR-004 envelope', async () => {
    const ip = freshIp();
    for (let i = 1; i <= 20; i++) {
      const res = await prelogin({ identifier: `rl-${i}@example.test` }, ip);
      expect(res.statusCode, `request ${i}`).toBe(200);
    }
    const res = await prelogin({ identifier: 'rl-21@example.test' }, ip);
    expect(res.statusCode).toBe(429);
    const retryAfter = Number(res.headers['retry-after']);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    const body = res.json() as { header: { code: number }; body: { errors: Array<{ code: string }> } };
    expect(body.header.code).toBe(429);
    expect(body.body.errors[0]!.code).toBe('RATE_LIMITED');
    expect(res.body).not.toContain('salt');
    expect(res.body).not.toContain('verifierSecret');
  });

  it('the limit is per IP: another address is unaffected', async () => {
    const blocked = freshIp();
    for (let i = 0; i < 21; i++) await prelogin({ identifier: 'per-ip@example.test' }, blocked);
    expect((await prelogin({ identifier: 'per-ip@example.test' }, blocked)).statusCode).toBe(429);
    expect((await prelogin({ identifier: 'per-ip@example.test' }, freshIp())).statusCode).toBe(200);
  });

  it('the window resets after one minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
    const ip = freshIp();
    for (let i = 0; i < 20; i++) {
      expect((await prelogin({ identifier: 'win@example.test' }, ip)).statusCode).toBe(200);
    }
    vi.setSystemTime(new Date('2027-01-01T00:00:59.999Z'));
    expect((await prelogin({ identifier: 'win@example.test' }, ip)).statusCode).toBe(429);
    vi.setSystemTime(new Date('2027-01-01T00:01:00Z'));
    expect((await prelogin({ identifier: 'win@example.test' }, ip)).statusCode).toBe(200);
  });

  it('malformed requests count too (the limit runs before body validation)', async () => {
    const ip = freshIp();
    for (let i = 0; i < 20; i++) expect((await prelogin({}, ip)).statusCode).toBe(400);
    expect((await prelogin({ identifier: 'valid@example.test' }, ip)).statusCode).toBe(429);
  });

  it('never touches failed_attempts / locked_until, even past the limit', async () => {
    const reg = await registerUser();
    raw.prepare('UPDATE users SET failed_attempts = 3 WHERE email = ?').run(reg.email);
    const before = userRow(reg.email);

    const ip = freshIp();
    const codes: number[] = [];
    for (let i = 0; i < 30; i++) codes.push((await prelogin({ identifier: reg.email }, ip)).statusCode);

    expect(codes.filter((c) => c === 200)).toHaveLength(20);
    expect(codes.filter((c) => c === 429)).toHaveLength(10);
    expect(userRow(reg.email)).toEqual(before);
    expect(before.failed_attempts).toBe(3);
    expect(before.locked_until).toBeNull();
  });

  it('a locked-out account still gets its real parameters (lockout is a prove-step concern, A §6.2)', async () => {
    const reg = await registerUser();
    const until = Date.now() + 15 * 60 * 1000;
    raw.prepare('UPDATE users SET failed_attempts = 5, locked_until = ? WHERE email = ?').run(
      Math.floor(until / 1000),
      reg.email,
    );
    const before = userRow(reg.email);
    const res = await prelogin({ identifier: reg.email }, freshIp());
    expect(res.statusCode).toBe(200);
    const { salt, verifierSecret } = reg;
    expect(res.json()).toMatchObject({ salt, verifierSecret });
    expect(userRow(reg.email)).toEqual(before);
  });
});

// ─── t_b14f6627 — pins found by the QA review of PR #179 ─────────────────────

describe('t_b14f6627: an email match wins over a username match (A §3.2 step 1)', () => {
  // Since ADR-008 C §12 (t_f1a078ba) registration refuses a username that
  // contains '@', so a username shaped like somebody else's email can only
  // exist as a legacy row (C §12: existing development accounts are not
  // migrated). The squatter's username is therefore set directly in the DB
  // after a normal registration. Whatever the order, prelogin on that email
  // must return the email owner's record, never the squatter's: otherwise the
  // victim derives with the attacker's salt/verifierSecret and can no longer
  // unlock. Both orders are tested so neither "first row" nor "last row" can
  // pass for "email match".
  let seq = 0;
  /** The prelogin pair of a register body (destructured: no field copy). */
  const params = ({ salt, verifierSecret }: PmV1RegisterBody) => ({ salt, verifierSecret });
  async function squat(order: 'attacker first' | 'victim first') {
    seq += 1;
    const victimEmail = `vic${seq}@example.test`;
    const victim = syntheticRegisterBody({ email: victimEmail, username: `squatvictim${seq}` });
    const attacker = syntheticRegisterBody({ email: `atk${seq}@example.test`, username: `squatter${seq}` });
    // C §12: the email-shaped username is refused at registration.
    const refused = await server.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { ...attacker, username: victimEmail },
    });
    expect(refused.statusCode).toBe(400);
    const bodies = order === 'attacker first' ? [attacker, victim] : [victim, attacker];
    for (const body of bodies) {
      const res = await server.inject({ method: 'POST', url: '/auth/register', payload: body });
      expect(res.statusCode).toBe(201);
    }
    // Legacy row: the squatter's username is the victim's email.
    raw.prepare('UPDATE users SET username = ? WHERE email = ?').run(victimEmail, attacker.email);
    attacker.username = victimEmail;
    return { victim, attacker, victimEmail };
  }

  it.each(['attacker first', 'victim first'] as const)(
    '%s: prelogin(victim email) returns the victim record, not the squatter',
    async (order) => {
      const { victim, attacker, victimEmail } = await squat(order);
      const ip = freshIp();
      for (const identifier of [victimEmail, `  ${victimEmail.toUpperCase()} `]) {
        const res = await prelogin({ identifier }, ip);
        expect(res.statusCode).toBe(200);
        const body = res.json() as { salt: string; verifierSecret: string };
        expect(body).toEqual({ ...params(victim), kdfParams: KDF_PARAMS });
        expect(body.salt).not.toBe(attacker.salt);
        expect(body.verifierSecret).not.toBe(attacker.verifierSecret);
      }
    },
  );

  it.each(['attacker first', 'victim first'] as const)(
    '%s: the other identifiers still resolve to their own owner',
    async (order) => {
      const { victim, attacker } = await squat(order);
      const ip = freshIp();
      const byAttackerEmail = (await prelogin({ identifier: attacker.email }, ip)).json();
      const byVictimUsername = (await prelogin({ identifier: victim.username }, ip)).json();
      expect(byAttackerEmail).toMatchObject(params(attacker));
      expect(byVictimUsername).toMatchObject(params(victim));
    },
  );
});

describe('t_b14f6627: identifier length boundary is 320 characters', () => {
  // Literal lengths (not MAX_IDENTIFIER_LENGTH ± 1), so a change of the
  // constant itself is caught.
  const ofLength = (n: number) => `${'a'.repeat(n - '@example.test'.length)}@example.test`;

  it('320 characters → 200 with the fake parameters of that identifier', async () => {
    const identifier = ofLength(320);
    expect(identifier).toHaveLength(320);
    const res = await prelogin({ identifier }, freshIp());
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ...expectedFake(fakeKey, identifier), kdfParams: KDF_PARAMS });
  });

  it('320 characters plus surrounding whitespace → 200 (the length is checked after trimming)', async () => {
    const identifier = ofLength(320);
    const res = await prelogin({ identifier: `  ${identifier}\t` }, freshIp());
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject(expectedFake(fakeKey, identifier));
  });

  it('321 characters → ADR-004 400 naming the identifier, no parameters', async () => {
    const identifier = ofLength(321);
    expect(identifier).toHaveLength(321);
    const res = await prelogin({ identifier }, freshIp());
    expect(res.statusCode).toBe(400);
    const body = res.json() as { body: { errors: Array<{ field: string }> } };
    expect(body.body.errors[0]!.field).toMatch(/identifier/);
    expect(res.body).not.toContain('salt');
    expect(res.body).not.toContain('verifierSecret');
  });
});

describe('t_b14f6627: the identifier is lowercased and trimmed ONLY (A §3.1.1)', () => {
  // U+FB01 LATIN SMALL LIGATURE FI: toLowerCase() keeps it, NFKC folds it to
  // "fi". U+0065 U+0301 (e + combining acute): NFC composes it to U+00E9. The
  // independent recomputation applies trim + lowercase and nothing else.
  it.each([
    ['U+FB01 ligature (NFKC-sensitive)', '  \uFB01Le.Lig@Example.TEST '],
    ['e + U+0301 combining acute (NFC-sensitive)', 'Jose\u0301.Comb@example.test'],
  ])('%s: fake values = HMAC over the lowercased + trimmed identifier', async (_label, identifier) => {
    const ip = freshIp();
    const res = await prelogin({ identifier }, ip);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject(expectedFake(fakeKey, identifier));

    for (const form of ['NFC', 'NFKC'] as const) {
      const folded = identifier.normalize(form);
      if (folded.trim().toLowerCase() === identifier.trim().toLowerCase()) continue;
      const other = (await prelogin({ identifier: folded }, ip)).json() as { salt: string; verifierSecret: string };
      expect(other).toMatchObject(expectedFake(fakeKey, folded));
      expect(other.salt).not.toBe(res.json().salt);
      expect(other.verifierSecret).not.toBe(res.json().verifierSecret);
    }
  });
});
