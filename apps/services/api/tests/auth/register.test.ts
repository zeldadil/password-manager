/** @fileoverview BE-OPB-3 (t_d3d7ac3d) — POST /auth/register on pm-v1.
 *
 * Normative reference: architecture/adr/ADR-008-auth-protocol-pm-v1.md,
 * Part A §2.1 (request), §2.2 (storage), §2.3 (response); Part C prevails.
 *
 * Test types: integration (real Fastify server + real migrated SQLite DB) and
 * security (authProof never stored / logged / echoed, no secret in the reply).
 *
 *   AC1 — body per A §2.1, no password field (legacy `password` /
 *         `masterPassword` → 400), kdfParams deep-equal KDF_PARAMS, exact
 *         decoded sizes 16/32/32/12/16 (+ wrapped key 32), uniqueness → 409.
 *   AC2 — serverSalt 32 B CSPRNG, verifierHash = HMAC-SHA256(serverSalt,
 *         authProof), authProof absent from the DB row, the DB file and the
 *         captured logs.
 *   AC3 — 201 body per A §2.3 with no secret material; every rejection case
 *         is exercised over HTTP below.
 *
 * AR-4: synthetic data only — random bytes generated at test time, `.test`
 * domains.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import './test-env';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from '../../src/schema';
import { createServer } from '../../src/server';
import { setTestDbOverride, type Db } from '../../src/db';
import { KDF_PARAMS } from '@password-manager/crypto';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syntheticRegisterBody } from '../helpers/pm-v1-register';
import { nextClientIp } from '../helpers/client-ip';
import { openTestSqlite } from '../helpers/test-sqlite';

const tmpDir = mkdtempSync(join(tmpdir(), 'pm-be-opb3-'));
const dbPath = join(tmpDir, 'test.db');

/** Every log line the server writes (pino JSON, level trace). */
const logLines: string[] = [];

let server: ReturnType<typeof createServer>;
let raw: Database.Database;
let liveDb: Db;
let seq = 0;

/** Unique synthetic identity per call. */
function identity(prefix = 'reg') {
  seq += 1;
  return { email: `${prefix}${seq}@example.test`, username: `${prefix}user${seq}` };
}

function register(payload: unknown) {
  return server.inject({
    method: 'POST',
    url: '/auth/register',
    payload: payload as object,
    remoteAddress: nextClientIp(),
  });
}

function userCount(): number {
  return (raw.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
}

function rowByEmail(email: string): Record<string, unknown> | undefined {
  return raw.prepare('SELECT * FROM users WHERE email = ?').get(email) as
    | Record<string, unknown>
    | undefined;
}

/** All textual encodings of a byte string a careless log/DB write could use. */
function encodings(bytes: Buffer): string[] {
  return [
    bytes.toString('base64'),
    bytes.toString('base64url'),
    bytes.toString('hex'),
    bytes.toString('hex').toUpperCase(),
  ];
}

beforeAll(async () => {
  const setupDb = openTestSqlite(dbPath);
  migrate(drizzle(setupDb, { schema }), {
    migrationsFolder: `${import.meta.dirname}/../../migrations`,
  });
  setupDb.close();

  const sql = openTestSqlite(dbPath);
  liveDb = drizzle(sql, { schema });
  setTestDbOverride(liveDb);
  raw = sql;

  // Capture EVERYTHING the server logs, at the most verbose level.
  server = createServer({
    logger: { level: 'trace', stream: { write: (msg: string) => void logLines.push(msg) } },
  });
  await server.ready();
});

afterAll(async () => {
  await server.close();
  try {
    rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

// ─── AC3 / A §2.3 — 201 response ─────────────────────────────────────────────

describe('BE-OPB-3: POST /auth/register — success (A §2.2, §2.3)', () => {
  it('returns 201 with exactly { id, email, username, kdfParams }', async () => {
    const id = identity();
    const res = await register(syntheticRegisterBody(id));

    expect(res.statusCode).toBe(201);
    const body = res.json() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['email', 'id', 'kdfParams', 'username']);
    expect(body.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(body.email).toBe(id.email);
    expect(body.username).toBe(id.username);
    expect(body.kdfParams).toEqual(KDF_PARAMS);
  });

  it('lower-cases email and username before storing and replying', async () => {
    const n = ++seq;
    const res = await register(
      syntheticRegisterBody({ email: `Mixed${n}@Example.TEST`, username: `MixedUser${n}` }),
    );
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      email: `mixed${n}@example.test`,
      username: `mixeduser${n}`,
    });
    expect(rowByEmail(`mixed${n}@example.test`)).toBeDefined();
  });

  it('accepts kdfParams with the KDF_PARAMS keys in a different order', async () => {
    const reordered = {
      hashLength: KDF_PARAMS.hashLength,
      parallelism: KDF_PARAMS.parallelism,
      iterations: KDF_PARAMS.iterations,
      memory: KDF_PARAMS.memory,
      algorithm: KDF_PARAMS.algorithm,
    };
    const res = await register(syntheticRegisterBody(identity(), { kdfParams: reordered }));
    expect(res.statusCode).toBe(201);
  });

  it('stores the client fields verbatim, KDF_PARAMS, and creates the vault', async () => {
    const id = identity();
    const payload = syntheticRegisterBody(id);
    const res = await register(payload);
    expect(res.statusCode).toBe(201);

    const row = rowByEmail(id.email)!;
    expect(row).toBeDefined();
    const same = (col: string, b64: string) =>
      expect(Buffer.compare(row[col] as Buffer, Buffer.from(b64, 'base64')), col).toBe(0);
    same('salt', payload.salt);
    same('verifier_secret', payload.verifierSecret);
    same('vault_key_encrypted', payload.vaultKeyEncrypted);
    same('vault_key_iv', payload.vaultKeyIv);
    same('vault_key_tag', payload.vaultKeyTag);
    // kdf_params is a drizzle json-mode TEXT column holding the JSON string of
    // KDF_PARAMS (same double encoding as before this change).
    expect(JSON.parse(JSON.parse(row.kdf_params as string))).toEqual(KDF_PARAMS);
    expect(row.failed_attempts).toBe(0);
    expect(row.locked_until).toBeNull();

    const vault = raw.prepare('SELECT COUNT(*) AS n FROM vaults WHERE owner_id = ?').get(row.id) as {
      n: number;
    };
    expect(vault.n).toBe(1);
  });
});

// ─── AC2 / A §2.2 — serverSalt + verifierHash ────────────────────────────────

describe('BE-OPB-3: verifier storage (A §2.2)', () => {
  it('stores a 32-byte serverSalt and verifierHash = HMAC-SHA256(serverSalt, authProof)', async () => {
    const id = identity();
    const payload = syntheticRegisterBody(id);
    const authProof = Buffer.from(payload.authProof, 'base64');
    expect((await register(payload)).statusCode).toBe(201);

    const row = rowByEmail(id.email)!;
    const serverSalt = row.server_salt as Buffer;
    const verifierHash = row.verifier_hash as Buffer;
    expect(serverSalt).toBeInstanceOf(Buffer);
    expect(serverSalt.length).toBe(32);
    expect(verifierHash.length).toBe(32);

    // Positive: independent recomputation with node:crypto.
    const expected = createHmac('sha256', serverSalt).update(authProof).digest();
    expect(Buffer.compare(verifierHash, expected)).toBe(0);
  });

  it('negative: verifierHash matches neither another proof nor the nearest wrong constructions', async () => {
    const id = identity();
    const payload = syntheticRegisterBody(id);
    const authProof = Buffer.from(payload.authProof, 'base64');
    expect((await register(payload)).statusCode).toBe(201);
    const row = rowByEmail(id.email)!;
    const serverSalt = row.server_salt as Buffer;
    const verifierHash = row.verifier_hash as Buffer;

    const otherProof = Buffer.from(authProof);
    otherProof[0] ^= 0x01; // one flipped bit
    const candidates: Record<string, Buffer> = {
      'HMAC with a one-bit-different proof': createHmac('sha256', serverSalt).update(otherProof).digest(),
      'swapped key/message': createHmac('sha256', authProof).update(serverSalt).digest(),
      'plain SHA-256(authProof) (superseded condition 3)': createHash('sha256').update(authProof).digest(),
      'SHA-256(serverSalt || authProof)': createHash('sha256')
        .update(Buffer.concat([serverSalt, authProof]))
        .digest(),
      'HMAC-SHA512 truncated': createHmac('sha512', serverSalt).update(authProof).digest().subarray(0, 32),
      'authProof itself': authProof,
    };
    for (const [label, value] of Object.entries(candidates)) {
      expect(Buffer.compare(verifierHash, value), label).not.toBe(0);
    }
  });

  it('generates a fresh serverSalt per registration (same authProof → different salt and hash)', async () => {
    const sharedProof = randomBytes(32).toString('base64');
    const a = identity();
    const b = identity();
    expect((await register(syntheticRegisterBody(a, { authProof: sharedProof }))).statusCode).toBe(201);
    expect((await register(syntheticRegisterBody(b, { authProof: sharedProof }))).statusCode).toBe(201);
    const ra = rowByEmail(a.email)!;
    const rb = rowByEmail(b.email)!;
    expect(Buffer.compare(ra.server_salt as Buffer, rb.server_salt as Buffer)).not.toBe(0);
    expect(Buffer.compare(ra.verifier_hash as Buffer, rb.verifier_hash as Buffer)).not.toBe(0);
  });

  it('serverSalt comes from the server, never from the client (a client serverSalt field is rejected)', async () => {
    const id = identity();
    const res = await register({
      ...syntheticRegisterBody(id),
      serverSalt: randomBytes(32).toString('base64'),
    });
    expect(res.statusCode).toBe(400);
    expect(rowByEmail(id.email)).toBeUndefined();
  });
});

// ─── AC2 security — authProof is discarded ───────────────────────────────────

describe('BE-OPB-3: security — authProof never stored, logged or echoed (A §2.2, §4.3, AR-2)', () => {
  it('authProof is absent from the DB row, the DB files, the replies and the captured logs', async () => {
    const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m),
    );
    const logStart = logLines.length;

    const id = identity('leak');
    const payload = syntheticRegisterBody(id);
    const authProof = Buffer.from(payload.authProof, 'base64');

    // Success path …
    const ok = await register(payload);
    expect(ok.statusCode).toBe(201);
    // … conflict path (same authProof, duplicate email) …
    const dup = await register({ ...payload, username: `${id.username}x` });
    expect(dup.statusCode).toBe(409);
    // … and a validation-failure path that still carries the authProof.
    const bad = await register({
      ...payload,
      email: `x${id.email}`,
      salt: randomBytes(15).toString('base64'),
    });
    expect(bad.statusCode).toBe(400);

    // 1) DB row: no column holds the proof, in raw bytes or any text encoding.
    const row = rowByEmail(id.email)!;
    for (const [col, value] of Object.entries(row)) {
      if (Buffer.isBuffer(value)) {
        expect(value.includes(authProof), `column ${col}`).toBe(false);
      } else if (typeof value === 'string') {
        for (const enc of encodings(authProof)) expect(value.includes(enc), `column ${col}`).toBe(false);
      }
    }

    // 2) The whole DB on disk (main file + WAL/journal if present).
    for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-journal`]) {
      if (!existsSync(file)) continue;
      const bytes = readFileSync(file);
      expect(bytes.includes(authProof), file).toBe(false);
      for (const enc of encodings(authProof)) expect(bytes.includes(Buffer.from(enc)), file).toBe(false);
    }

    // 3) Replies.
    for (const res of [ok, dup, bad]) {
      for (const enc of encodings(authProof)) expect(res.body.includes(enc)).toBe(false);
    }

    // 4) Logs: the capture really recorded these requests (non-vacuous) …
    const captured = logLines.slice(logStart).join('\n');
    expect(captured).toContain('/auth/register');
    expect(captured).toContain('"statusCode":201');
    expect(captured).toContain('"statusCode":409');
    expect(captured).toContain('"statusCode":400');
    // … and no line contains the proof in any encoding.
    for (const enc of encodings(authProof)) expect(captured.includes(enc)).toBe(false);
    for (const spy of consoleSpies) {
      const text = spy.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
      for (const enc of encodings(authProof)) expect(text.includes(enc)).toBe(false);
      spy.mockRestore();
    }
  });

  it('the 201 reply contains none of the submitted binary material', async () => {
    const payload = syntheticRegisterBody(identity());
    const res = await register(payload);
    expect(res.statusCode).toBe(201);
    for (const field of [
      'salt',
      'verifierSecret',
      'authProof',
      'vaultKeyEncrypted',
      'vaultKeyIv',
      'vaultKeyTag',
    ] as const) {
      const bytes = Buffer.from(payload[field], 'base64');
      for (const enc of encodings(bytes)) expect(res.body.includes(enc), field).toBe(false);
    }
    for (const key of ['salt', 'serverSalt', 'verifierHash', 'verifierSecret', 'authProof', 'vaultKeyEncrypted']) {
      expect(res.json()).not.toHaveProperty(key);
    }
  });
});

// ─── AC1 / AC3 — rejection cases (400) ───────────────────────────────────────

type Body = Record<string, unknown>;
type Mutator = (body: Body) => Body;

const set =
  (key: string, value: unknown): Mutator =>
  (b) => ({ ...b, [key]: value });
const drop =
  (key: string): Mutator =>
  (b) => {
    const copy = { ...b };
    delete copy[key];
    return copy;
  };
const kdf =
  (patch: Body, remove?: string): Mutator =>
  (b) => {
    const k: Body = { ...KDF_PARAMS, ...patch };
    if (remove) delete k[remove];
    return { ...b, kdfParams: k };
  };

/** Decoded sizes, A §2.1 (+ wrapped vault key, see register-body.ts). */
const SIZES = {
  salt: 16,
  verifierSecret: 32,
  authProof: 32,
  vaultKeyEncrypted: 32,
  vaultKeyIv: 12,
  vaultKeyTag: 16,
} as const;

const REQUIRED = [
  'email',
  'username',
  'salt',
  'kdfParams',
  'verifierSecret',
  'authProof',
  'vaultKeyEncrypted',
  'vaultKeyIv',
  'vaultKeyTag',
] as const;

/** 16 bytes whose canonical base64 ends in "A==": swapping the last data char
 * for "B" keeps the same decoded bytes (the low 4 bits are padding bits) but is
 * no longer canonical. */
function nonCanonicalTag(): string {
  const s = Buffer.alloc(16, 0).toString('base64');
  return `${s.slice(0, -3)}B==`;
}

function withSpace(): string {
  const s = randomBytes(16).toString('base64');
  return `${s.slice(0, 8)} ${s.slice(8)}`;
}

const rejectionCases: Array<[string, Mutator, string | undefined]> = [
  // No password field, ever (A §2.1).
  ['legacy `password` field on an otherwise valid body', set('password', 'legacy-pw'), '/password'],
  ['legacy `masterPassword` field on an otherwise valid body', set('masterPassword', 'legacy-pw'), '/masterPassword'],
  ['unknown top-level field', set('role', 'admin'), '/role'],
  // Required fields.
  ...REQUIRED.map((f): [string, Mutator, undefined] => [`missing ${f}`, drop(f), undefined]),
  // kdfParams must deep-equal KDF_PARAMS.
  ['kdfParams.memory weaker (32768)', kdf({ memory: 32768 }), '/kdfParams/memory'],
  ['kdfParams.memory stronger (131072)', kdf({ memory: 131072 }), '/kdfParams/memory'],
  ['kdfParams.iterations 2', kdf({ iterations: 2 }), '/kdfParams/iterations'],
  ['kdfParams.parallelism 1', kdf({ parallelism: 1 }), '/kdfParams/parallelism'],
  ['kdfParams.hashLength 16', kdf({ hashLength: 16 }), '/kdfParams/hashLength'],
  ['kdfParams.algorithm argon2i', kdf({ algorithm: 'argon2i' }), '/kdfParams/algorithm'],
  ['kdfParams.algorithm Argon2id (case)', kdf({ algorithm: 'Argon2id' }), '/kdfParams/algorithm'],
  ['kdfParams.memory as string "65536" (no coercion)', kdf({ memory: '65536' }), '/kdfParams/memory'],
  ['kdfParams.iterations 3.5', kdf({ iterations: 3.5 }), '/kdfParams/iterations'],
  ['kdfParams extra key', kdf({ version: 19 }), '/kdfParams/version'],
  ['kdfParams missing key', kdf({}, 'parallelism'), '/kdfParams/parallelism'],
  ['kdfParams null', set('kdfParams', null), '/kdfParams'],
  ['kdfParams array', set('kdfParams', []), '/kdfParams'],
  ['kdfParams string', set('kdfParams', 'argon2id'), '/kdfParams'],
  // Exact decoded sizes.
  ...Object.entries(SIZES).flatMap(([f, n]): Array<[string, Mutator, string]> => [
    [`${f} decodes to ${n - 1} bytes`, set(f, randomBytes(n - 1).toString('base64')), `/${f}`],
    [`${f} decodes to ${n + 1} bytes`, set(f, randomBytes(n + 1).toString('base64')), `/${f}`],
    [`${f} empty string`, set(f, ''), `/${f}`],
    [`${f} not a string`, set(f, 12345), `/${f}`],
  ]),
  // Strict base64 (A §1.4: standard alphabet, with padding).
  ['salt without padding', set('salt', randomBytes(16).toString('base64').replace(/=+$/, '')), '/salt'],
  ['salt in base64url alphabet', set('salt', `${Buffer.alloc(16, 0xfb).toString('base64url')}==`), '/salt'],
  ['salt with embedded whitespace', set('salt', withSpace()), '/salt'],
  ['salt with invalid characters', set('salt', `!!!!${randomBytes(16).toString('base64').slice(4)}`), '/salt'],
  ['vaultKeyTag non-canonical padding bits', set('vaultKeyTag', nonCanonicalTag()), '/vaultKeyTag'],
  // Identity fields.
  ['email not an address', set('email', 'not-an-email'), '/email'],
  ['email with whitespace', set('email', 'a b@example.test'), '/email'],
  ['email not a string', set('email', 42), '/email'],
  ['username too short', set('username', 'ab'), '/username'],
  ['username too long', set('username', 'u'.repeat(33)), '/username'],
  ['username not a string', set('username', ['x']), '/username'],
];

describe('BE-OPB-3: rejection cases — 400 (A §2.1)', () => {
  it.each(rejectionCases)('400: %s', async (_name, mutate, field) => {
    const id = identity('rej');
    const before = userCount();
    const payload = mutate(syntheticRegisterBody(id) as unknown as Body);
    const res = await register(payload);

    expect(res.statusCode).toBe(400);
    const body = res.json() as {
      header: { code: number; status: string };
      body: { errors: Array<{ field: string }> };
    };
    expect(body.header).toMatchObject({ code: 400, status: 'error' });
    if (field) expect(body.body.errors[0]!.field).toBe(field);
    // Nothing was written.
    expect(userCount()).toBe(before);
    expect(rowByEmail(id.email)).toBeUndefined();
  });

  it('400: the legacy { masterPassword, email, username } body, naming the password field', async () => {
    const id = identity('legacy');
    const res = await register({ masterPassword: 'legacy-pw', ...id });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { body: { errors: Array<{ field: string }> } }).body.errors[0]!.field).toBe(
      '/masterPassword',
    );
    expect(rowByEmail(id.email)).toBeUndefined();
  });

  it('400: body is a JSON array', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/auth/register',
      remoteAddress: nextClientIp(),
      headers: { 'content-type': 'application/json' },
      payload: '[]',
    });
    expect(res.statusCode).toBe(400);
  });

  it('400/415: non-JSON body', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/auth/register',
      remoteAddress: nextClientIp(),
      headers: { 'content-type': 'text/plain' },
      payload: 'not json',
    });
    expect([400, 415]).toContain(res.statusCode);
  });

  it('error replies name fields only, never the submitted values', async () => {
    const short = randomBytes(15).toString('base64');
    const payload = syntheticRegisterBody(identity('msg'), { salt: short });
    const res = await register(payload);
    expect(res.statusCode).toBe(400);
    expect(res.body.includes(short)).toBe(false);
    expect(res.body.includes(payload.authProof)).toBe(false);
  });
});

// ─── AC1 — uniqueness (409) ─────────────────────────────────────────────────

describe('BE-OPB-3: uniqueness — 409 (A §2.1)', () => {
  it('409 for a duplicate email, also when only the case differs; no row added', async () => {
    const id = identity('dup');
    expect((await register(syntheticRegisterBody(id))).statusCode).toBe(201);
    const before = userCount();

    const same = await register(syntheticRegisterBody({ email: id.email, username: `${id.username}b` }));
    expect(same.statusCode).toBe(409);
    expect(same.json()).toMatchObject({ error: 'Conflict' });

    const cased = await register(
      syntheticRegisterBody({ email: id.email.toUpperCase(), username: `${id.username}c` }),
    );
    expect(cased.statusCode).toBe(409);
    expect(userCount()).toBe(before);
  });

  it('409 for a duplicate username, also when only the case differs; no row added', async () => {
    const id = identity('dup');
    expect((await register(syntheticRegisterBody(id))).statusCode).toBe(201);
    const before = userCount();

    const same = await register(syntheticRegisterBody({ email: `b${id.email}`, username: id.username }));
    expect(same.statusCode).toBe(409);
    const cased = await register(
      syntheticRegisterBody({ email: `c${id.email}`, username: id.username.toUpperCase() }),
    );
    expect(cased.statusCode).toBe(409);
    expect(userCount()).toBe(before);
  });

  it('409 (not 500) when a concurrent registration wins between the pre-check and the insert', async () => {
    const id = identity('race');
    expect((await register(syntheticRegisterBody(id))).statusCode).toBe(201);
    const before = userCount();

    // Simulate the race window: both uniqueness pre-checks see "no user", so
    // the UNIQUE constraints on users.email / users.username must decide.
    const spy = vi.spyOn(liveDb.query.users, 'findFirst').mockResolvedValue(undefined);
    try {
      const res = await register(syntheticRegisterBody(id));
      expect(spy).toHaveBeenCalled();
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'Conflict' });
    } finally {
      spy.mockRestore();
    }
    expect(userCount()).toBe(before);
    // The transaction rolled back: no orphan vault for a phantom user either.
    const orphans = raw
      .prepare('SELECT COUNT(*) AS n FROM vaults WHERE owner_id NOT IN (SELECT id FROM users)')
      .get() as { n: number };
    expect(orphans.n).toBe(0);
  });
});
