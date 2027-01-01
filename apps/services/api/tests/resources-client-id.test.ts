/** @fileoverview BE-RES-2 (t_7d75c413): POST/PATCH /api/v1/resources under
 * ADR-010 §5 (client-generated id), §9 (strict secret sizes) and §10 (IV
 * uniqueness per vault + security event).
 *
 * Test type: integration — real Fastify server (createServer), real migrated
 * SQLite file, every pino line captured at level trace.
 *
 * AR-3: positive + negative + abuse cases.
 * AR-4: synthetic data only — random bytes the API never decrypts.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import './auth/test-env';
import { randomBytes, randomUUID } from 'node:crypto';
import * as schema from '../src/schema';
import { eq } from 'drizzle-orm';
import { createTestServer, type TestServer } from './helpers/test-server';
import { syntheticAccount } from './helpers/pm-v1-register';
import { nextClientIp } from './helpers/client-ip';
import { freshIvB64, newResourceId } from './helpers/resource-fixtures';

/** Every log line the server writes (pino JSON, level trace), since createServer. */
const logLines: string[] = [];

let t: TestServer;
let seq = 0;

interface ErrorEnvelope {
  header: { id: string; status: string; servertime: number; code: number; action: string; message: string };
  body: { errors: Array<{ code: string; field: string; message: string }> };
}

async function account(label: string) {
  seq += 1;
  const acct = syntheticAccount({ email: `res2-${label}-${seq}@example.test`, username: `res2u${seq}${label.slice(0, 8)}` });
  const reg = await t.server.inject({
    method: 'POST',
    url: '/auth/register',
    payload: acct.registerBody,
    remoteAddress: nextClientIp(),
  });
  expect(reg.statusCode).toBe(201);
  const unlock = await t.server.inject({ method: 'POST', url: '/auth/unlock', payload: acct.unlockBody() });
  expect(unlock.statusCode).toBe(200);
  const { accessToken } = unlock.json() as { accessToken: string };
  return { userId: (reg.json() as { id: string }).id, auth: { authorization: `Bearer ${accessToken}` } };
}

function body(overrides: Record<string, unknown> = {}) {
  return {
    id: newResourceId(),
    name: 'Client-id entry',
    type: 'password-and-description',
    secretCiphertext: randomBytes(48).toString('base64'),
    secretIv: freshIvB64(),
    secretTag: randomBytes(16).toString('base64'),
    ...overrides,
  };
}

function post(auth: Record<string, string>, payload: unknown) {
  return t.server.inject({ method: 'POST', url: '/api/v1/resources', headers: auth, payload: payload as object });
}

function patch(auth: Record<string, string>, id: string, payload: unknown) {
  return t.server.inject({ method: 'PATCH', url: `/api/v1/resources/${id}`, headers: auth, payload: payload as object });
}

function resourceCount(): number {
  return (t.db.$client.prepare('SELECT COUNT(*) AS n FROM resources').get() as { n: number }).n;
}

function rowById(id: string) {
  return t.db.$client.prepare('SELECT * FROM resources WHERE id = ?').get(id) as Record<string, unknown> | undefined;
}

/** The envelope minus the per-request fields (header.id, servertime). */
function stable(res: { json(): unknown }) {
  const env = res.json() as ErrorEnvelope;
  const { id: _id, servertime: _st, ...header } = env.header;
  return { header, body: env.body };
}

function expectFieldError(res: { statusCode: number; json(): unknown }, status: number, field: string) {
  expect(res.statusCode).toBe(status);
  const env = res.json() as ErrorEnvelope;
  expect(env.header.status).toBe('error');
  expect(env.body.errors).toHaveLength(1);
  expect(env.body.errors[0]!.field).toBe(field);
}

function securityEvents(): Array<Record<string, unknown>> {
  return logLines
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((o) => o.securityEvent === 'resource_secret_iv_reuse');
}

beforeAll(async () => {
  t = await createTestServer('pm-be-res2-', {
    logger: { level: 'trace', stream: { write: (msg: string) => void logLines.push(msg) } },
  });
});

afterAll(async () => {
  await t.close();
});

// ─── AC1 / AC3 — ADR-010 §5: the client chooses the id ──────────────────────

describe('BE-RES-2 AC1/AC3: POST requires a client UUID v4 id (ADR-010 §5)', () => {
  it('valid id → 201 with the SAME id; the DB row carries it; the server never substitutes its own', async () => {
    const a = await account('valid');
    const payload = body();
    const res = await post(a.auth, payload);
    expect(res.statusCode).toBe(201);
    const created = (res.json() as { body: { id: string; secretIv: string } }).body;
    expect(created.id).toBe(payload.id);
    expect(created.secretIv).toBe(payload.secretIv);
    expect(rowById(payload.id)).toBeDefined();
    const get = await t.server.inject({ method: 'GET', url: `/api/v1/resources/${payload.id}`, headers: a.auth });
    expect(get.statusCode).toBe(200);
    expect((get.json() as { body: { id: string } }).body.id).toBe(payload.id);
  });

  it('missing id → 400 naming /id, nothing inserted', async () => {
    const a = await account('missing');
    const { id: _drop, ...noId } = body();
    const before = resourceCount();
    const res = await post(a.auth, noId);
    expectFieldError(res, 400, '/id');
    expect(resourceCount()).toBe(before);
  });

  it('null id → 400 naming /id', async () => {
    const a = await account('null');
    expectFieldError(await post(a.auth, body({ id: null })), 400, '/id');
  });

  it.each([
    ['UUID v1', '3b241101-e2bb-11ed-8caf-4136c566a962'],
    ['UUID v7', '018f3c1e-7a2b-7c3d-8e4f-5a6b7c8d9e0f'],
    ['uppercase v4', randomUUID().toUpperCase()],
    ['nil UUID', '00000000-0000-0000-0000-000000000000'],
    ['not a UUID', 'resource-1'],
    ['number (would be coerced to "42" by Ajv)', 42],
    ['one-element array (would be unwrapped by Ajv)', [randomUUID()]],
  ])('non-v4 / malformed id (%s) → 400 naming /id, nothing inserted', async (_label, id) => {
    const a = await account('badid');
    const before = resourceCount();
    expectFieldError(await post(a.auth, body({ id })), 400, '/id');
    expect(resourceCount()).toBe(before);
  });

  it('duplicate id in the caller own vault → 409 naming /id; the existing resource is untouched', async () => {
    const a = await account('dup-own');
    const first = body();
    expect((await post(a.auth, first)).statusCode).toBe(201);
    const rowBefore = rowById(first.id);
    const before = resourceCount();

    const res = await post(a.auth, body({ id: first.id, name: 'Overwrite attempt' }));
    expectFieldError(res, 409, '/id');
    expect(resourceCount()).toBe(before);
    expect(rowById(first.id)).toEqual(rowBefore);
  });

  it('duplicate id held by ANOTHER user → 409, no leak: same envelope as the own-vault case, no foreign data', async () => {
    const owner = await account('dup-x-owner');
    const prober = await account('dup-x-prober');
    const foreign = body({ name: 'zz-foreign-name-zz' });
    expect((await post(owner.auth, foreign)).statusCode).toBe(201);
    const foreignRow = rowById(foreign.id);

    const own = body();
    expect((await post(prober.auth, own)).statusCode).toBe(201);

    const onForeign = await post(prober.auth, body({ id: foreign.id }));
    const onOwn = await post(prober.auth, body({ id: own.id }));
    expect(onForeign.statusCode).toBe(409);
    // Indistinguishable from a conflict on the prober's own resource.
    expect(stable(onForeign)).toEqual(stable(onOwn));
    // Nothing from the foreign resource or its owner appears in the response.
    for (const leak of [foreign.name, foreign.secretIv, foreign.secretCiphertext, foreign.secretTag, owner.userId]) {
      expect(onForeign.payload).not.toContain(leak);
    }
    expect((onForeign.json() as ErrorEnvelope).body.errors[0]!.message).toBe(
      'The request conflicts with the current state of the resource.',
    );
    // The foreign resource is untouched and still not readable by the prober.
    expect(rowById(foreign.id)).toEqual(foreignRow);
    const get = await t.server.inject({ method: 'GET', url: `/api/v1/resources/${foreign.id}`, headers: prober.auth });
    expect(get.statusCode).toBe(404);
  });

  it('an id of a SOFT-DELETED resource is still taken → 409 (ids are never recycled)', async () => {
    const a = await account('dup-deleted');
    const first = body();
    expect((await post(a.auth, first)).statusCode).toBe(201);
    const del = await t.server.inject({ method: 'DELETE', url: `/api/v1/resources/${first.id}`, headers: a.auth });
    expect(del.statusCode).toBe(200);
    expectFieldError(await post(a.auth, body({ id: first.id })), 409, '/id');
  });

  it('a retried identical create (same id AND same IV) gets the plain id 409, not an IV-reuse security event', async () => {
    const a = await account('retry');
    const payload = body();
    expect((await post(a.auth, payload)).statusCode).toBe(201);
    const eventsBefore = securityEvents().length;
    expectFieldError(await post(a.auth, payload), 409, '/id');
    expect(securityEvents().length).toBe(eventsBefore);
  });

  it('concurrent creates with the same id: exactly one 201, the others 409, one row', async () => {
    const a = await account('race');
    const id = newResourceId();
    const results = await Promise.all(Array.from({ length: 8 }, () => post(a.auth, body({ id }))));
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes.filter((c) => c === 201)).toHaveLength(1);
    expect(codes.filter((c) => c === 409)).toHaveLength(7);
    expect((t.db.$client.prepare('SELECT COUNT(*) AS n FROM resources WHERE id = ?').get(id) as { n: number }).n).toBe(1);
  });

  it('unauthenticated POST with a valid body is still 401 (the id check does not open the route)', async () => {
    const res = await post({}, body());
    expect(res.statusCode).toBe(401);
  });
});

// ─── ADR-010 §9 — strict sizes on POST and PATCH (architect comment) ────────

describe('BE-RES-2: secret field sizes after strict base64 decoding (ADR-010 §9)', () => {
  const cases: Array<[string, string, unknown]> = [
    ['secretIv 11 bytes', 'secretIv', randomBytes(11).toString('base64')],
    ['secretIv 13 bytes', 'secretIv', randomBytes(13).toString('base64')],
    ['secretIv URL-safe base64', 'secretIv', Buffer.alloc(12, 0xfb).toString('base64url')],
    ['secretTag 15 bytes', 'secretTag', randomBytes(15).toString('base64')],
    ['secretTag 17 bytes', 'secretTag', randomBytes(17).toString('base64')],
    ['secretTag unpadded', 'secretTag', randomBytes(16).toString('base64').replace(/=+$/, '')],
    ['secretCiphertext empty', 'secretCiphertext', ''],
    ['secretCiphertext garbage', 'secretCiphertext', '!!!not-base64!!!'],
    ['secretCiphertext number', 'secretCiphertext', 1234],
  ];

  it.each(cases)('POST: %s → 400 naming the field, nothing inserted', async (_label, field, value) => {
    const a = await account('size-post');
    const before = resourceCount();
    expectFieldError(await post(a.auth, body({ [field]: value })), 400, `/${field}`);
    expect(resourceCount()).toBe(before);
  });

  it.each(cases)('PATCH: %s → 400 naming the field, row unchanged', async (_label, field, value) => {
    const a = await account('size-patch');
    const created = body();
    expect((await post(a.auth, created)).statusCode).toBe(201);
    const rowBefore = rowById(created.id);
    expectFieldError(await patch(a.auth, created.id, { [field]: value }), 400, `/${field}`);
    expect(rowById(created.id)).toEqual(rowBefore);
  });

  it('POST: boundary sizes are accepted — 12-byte IV, 16-byte tag, 1-byte ciphertext', async () => {
    const a = await account('size-ok');
    const res = await post(a.auth, body({ secretCiphertext: randomBytes(1).toString('base64') }));
    expect(res.statusCode).toBe(201);
  });

  it('PATCH: a valid rotation (fresh 12-byte IV, 16-byte tag) is stored byte-for-byte', async () => {
    const a = await account('size-rot');
    const created = body();
    expect((await post(a.auth, created)).statusCode).toBe(201);
    const next = { secretCiphertext: randomBytes(33).toString('base64'), secretIv: freshIvB64(), secretTag: randomBytes(16).toString('base64') };
    const res = await patch(a.auth, created.id, next);
    expect(res.statusCode).toBe(200);
    const row = rowById(created.id)!;
    expect((row.secret_iv as Buffer).toString('base64')).toBe(next.secretIv);
    expect((row.secret_tag as Buffer).toString('base64')).toBe(next.secretTag);
    expect((row.secret_ciphertext as Buffer).toString('base64')).toBe(next.secretCiphertext);
  });
});

// ─── ADR-010 §10 — IV unique per vault + security event (architect comment) ─

describe('BE-RES-2: secretIv unique within a vault, reuse → 409 + security event (ADR-010 §10)', () => {
  it('POST reusing an IV already stored in the same vault → 409 naming /secretIv, event logged, nothing inserted', async () => {
    const a = await account('iv-post');
    const first = body();
    expect((await post(a.auth, first)).statusCode).toBe(201);
    const before = resourceCount();
    const eventsBefore = securityEvents().length;

    const second = body({ secretIv: first.secretIv });
    const res = await post(a.auth, second);
    expectFieldError(res, 409, '/secretIv');
    expect(resourceCount()).toBe(before);
    expect(rowById(second.id)).toBeUndefined();

    const events = securityEvents().slice(eventsBefore);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ level: 40, operation: 'create', userId: a.userId, resourceId: second.id });
    expect(typeof events[0]!.vaultId).toBe('string');
  });

  it('the IV of a SOFT-DELETED resource of the same vault is still taken (it was used under that key)', async () => {
    const a = await account('iv-deleted');
    const first = body();
    expect((await post(a.auth, first)).statusCode).toBe(201);
    await t.server.inject({ method: 'DELETE', url: `/api/v1/resources/${first.id}`, headers: a.auth });
    expectFieldError(await post(a.auth, body({ secretIv: first.secretIv })), 409, '/secretIv');
  });

  it('the same IV in ANOTHER vault is accepted (different vault key) — and reveals nothing', async () => {
    const a = await account('iv-x-a');
    const b = await account('iv-x-b');
    const first = body();
    expect((await post(a.auth, first)).statusCode).toBe(201);
    const eventsBefore = securityEvents().length;
    expect((await post(b.auth, body({ secretIv: first.secretIv }))).statusCode).toBe(201);
    expect(securityEvents().length).toBe(eventsBefore);
  });

  it("PATCH reusing ANOTHER resource's IV of the same vault → 409, event logged, row unchanged", async () => {
    const a = await account('iv-patch-other');
    const r1 = body();
    const r2 = body();
    expect((await post(a.auth, r1)).statusCode).toBe(201);
    expect((await post(a.auth, r2)).statusCode).toBe(201);
    const rowBefore = rowById(r2.id);
    const eventsBefore = securityEvents().length;

    const res = await patch(a.auth, r2.id, {
      secretCiphertext: randomBytes(20).toString('base64'),
      secretIv: r1.secretIv,
      secretTag: randomBytes(16).toString('base64'),
      name: 'renamed in the same request',
    });
    expectFieldError(res, 409, '/secretIv');
    expect(rowById(r2.id)).toEqual(rowBefore);
    const events = securityEvents().slice(eventsBefore);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ operation: 'update', userId: a.userId, resourceId: r2.id });
  });

  it('PATCH re-sending the resource OWN current IV → 409 (re-encryption needs a fresh IV, ADR-010 §2)', async () => {
    const a = await account('iv-patch-self');
    const r = body();
    expect((await post(a.auth, r)).statusCode).toBe(201);
    const rowBefore = rowById(r.id);
    const res = await patch(a.auth, r.id, {
      secretCiphertext: randomBytes(20).toString('base64'),
      secretIv: r.secretIv,
      secretTag: randomBytes(16).toString('base64'),
    });
    expectFieldError(res, 409, '/secretIv');
    expect(rowById(r.id)).toEqual(rowBefore);
  });

  it('PATCH without secret fields never trips the IV check', async () => {
    const a = await account('iv-patch-meta');
    const r = body();
    expect((await post(a.auth, r)).statusCode).toBe(201);
    expect((await patch(a.auth, r.id, { name: 'metadata only', favorite: true })).statusCode).toBe(200);
  });

  it('the DB enforces the invariant on its own: a direct duplicate (vault_id, secret_iv) insert fails', async () => {
    const a = await account('iv-db');
    const r = body();
    expect((await post(a.auth, r)).statusCode).toBe(201);
    const row = rowById(r.id)!;
    const now = new Date();
    expect(() =>
      t.db
        .insert(schema.resources)
        .values({
          id: newResourceId(),
          vaultId: row.vault_id as string,
          ownerId: a.userId,
          name: 'direct',
          type: 'password-and-description',
          secretCiphertext: randomBytes(8),
          secretIv: row.secret_iv as Buffer,
          secretTag: randomBytes(16),
          createdAt: now,
          updatedAt: now,
        })
        .run(),
    ).toThrow(/UNIQUE constraint failed: resources\.vault_id, resources\.secret_iv/);
    const [check] = await t.db.select().from(schema.resources).where(eq(schema.resources.id, r.id));
    expect(check).toBeDefined();
  });
});

// ─── AR-2 — no secret material in any log line ──────────────────────────────

describe('BE-RES-2: the security event and every log line stay free of secret material (AR-2)', () => {
  it('after IV-reuse attempts on POST and PATCH, no log line contains the IV, ciphertext or tag in any encoding', async () => {
    const a = await account('log-scan');
    const first = body();
    expect((await post(a.auth, first)).statusCode).toBe(201);
    const reuse = body({ secretIv: first.secretIv });
    expect((await post(a.auth, reuse)).statusCode).toBe(409);
    const other = body();
    expect((await post(a.auth, other)).statusCode).toBe(201);
    const patchBody = {
      secretCiphertext: randomBytes(24).toString('base64'),
      secretIv: first.secretIv,
      secretTag: randomBytes(16).toString('base64'),
    };
    expect((await patch(a.auth, other.id, patchBody)).statusCode).toBe(409);

    // Whole capture since createServer(), not a window (a secret logged at
    // registration time would otherwise slip through).
    const captured = logLines.join('\n');
    const blobs = [first, reuse, other, patchBody].flatMap((b) => [b.secretIv, b.secretCiphertext, b.secretTag]);
    for (const value of blobs) {
      const bytes = Buffer.from(value, 'base64');
      for (const enc of [value, bytes.toString('base64url'), bytes.toString('hex'), bytes.toString('hex').toUpperCase()]) {
        expect(captured).not.toContain(enc);
      }
    }
    // The events themselves carry exactly the documented keys.
    for (const e of securityEvents()) {
      const { level: _l, time: _t, pid: _p, hostname: _h, reqId: _r, msg, ...rest } = e;
      expect(Object.keys(rest).sort()).toEqual(['operation', 'resourceId', 'securityEvent', 'userId', 'vaultId']);
      expect(msg).toBe('security event: resource secret IV reuse rejected (ADR-010 §10)');
    }
  });
});
