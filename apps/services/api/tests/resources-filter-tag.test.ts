/** @fileoverview t_6c134a63: GET /api/v1/resources?filter[tag]=<tagId> — integration tests.
 *
 * Test type: integration (real Fastify server via createServer(), real
 * migrated SQLite DB, tags created through POST /api/v1/tags, resources
 * through POST /api/v1/resources).
 *
 * Acceptance criteria covered:
 *  AC1 filter[tag] returns only the caller's resources carrying that tag;
 *      ANDs with filter[search]; another user's tag gives an empty list with
 *      the same 200 response as an unknown tag (no leak, no different error).
 *  AC2 a malformed tag id → 400 naming the field `/filter[tag]`.
 *  AC3 negative control: the mutants script in tests/evidence/t_6c134a63/
 *      disables the filter (and each other guard) and shows this file goes red.
 *
 * t_f6aa420f: the "before pagination" spec no longer depends on the DB scan
 * order (dedicated vault split into two disjoint tags), and a whitespace-padded
 * tag id gives 400 (no trim — architect decision on ADR-004 FilterTag).
 *
 * AR-4: synthetic data only — opaque random base64 "ciphertexts".
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import './auth/test-env';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import * as schema from '../src/schema';
import { createTestServer, type TestServer } from './helpers/test-server';
import { syntheticAccount } from './helpers/pm-v1-register';
import { freshIvB64, newResourceId } from './helpers/resource-fixtures';

const FAKE_SECRET_B64 = Buffer.from('synthetic-secret-payload-not-real').toString('base64');
const FAKE_TAG_B64 = Buffer.alloc(16, 0xcd).toString('base64');

interface ListBody {
  body: { data: Array<{ id: string; name: string; tagIds: string[] }> };
}
interface ErrorBody {
  body: { errors: Array<{ code: string; field: string; message: string }> };
}

const TAG_KEY = encodeURIComponent('filter[tag]');
const SEARCH_KEY = encodeURIComponent('filter[search]');
const ARRAY_KEY = encodeURIComponent('filter[]');

describe('t_6c134a63: GET /api/v1/resources?filter[tag]=<tagId>', () => {
  let t: TestServer;

  // Caller A and a second user B, each with their own vault.
  let tokenA = '';
  let tokenB = '';
  let tagWork = ''; // A's tag
  let tagHome = ''; // A's tag
  let tagEmpty = ''; // A's tag, on no resource
  let tagDeleted = ''; // A's tag, attached then soft-deleted
  let tagOfB = ''; // B's tag
  const ids: Record<string, string> = {};

  async function registerAndUnlock(label: string): Promise<string> {
    const suffix = Math.random().toString(36).slice(2, 10);
    const account = syntheticAccount({
      email: `filter-tag-${label}-${suffix}@example.test`,
      username: `ftag${label}${suffix}`,
    });
    const reg = await t.server.inject({ method: 'POST', url: '/auth/register', payload: account.registerBody });
    expect(reg.statusCode).toBe(201);
    const unlock = await t.server.inject({ method: 'POST', url: '/auth/unlock', payload: account.unlockBody() });
    expect(unlock.statusCode).toBe(200);
    return (unlock.json() as { accessToken: string }).accessToken;
  }

  async function createTag(token: string, name: string): Promise<string> {
    const res = await t.server.inject({
      method: 'POST',
      url: '/api/v1/tags',
      headers: { authorization: `Bearer ${token}` },
      payload: { name },
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { body: { id: string } }).body.id;
  }

  async function createResource(token: string, name: string, tagIds: string[]): Promise<string> {
    const id = newResourceId();
    const res = await t.server.inject({
      method: 'POST',
      url: '/api/v1/resources',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        id,
        name,
        type: 'username-password-uri',
        username: 'synthetic-user',
        uri: 'https://example.test',
        secretCiphertext: FAKE_SECRET_B64,
        secretIv: freshIvB64(),
        secretTag: FAKE_TAG_B64,
        tagIds,
      },
    });
    expect(res.statusCode).toBe(201);
    return id;
  }

  async function list(token: string, query: string) {
    return t.server.inject({
      method: 'GET',
      url: `/api/v1/resources?${query}`,
      headers: { authorization: `Bearer ${token}` },
    });
  }

  async function listIds(token: string, query: string): Promise<string[]> {
    const res = await list(token, query);
    expect(res.statusCode).toBe(200);
    return (res.json() as ListBody).body.data.map((r) => r.id).sort();
  }

  const sorted = (...xs: string[]) => [...xs].sort();

  beforeAll(async () => {
    t = await createTestServer('pm-filter-tag-');
    tokenA = await registerAndUnlock('a');
    tokenB = await registerAndUnlock('b');

    tagWork = await createTag(tokenA, 'work');
    tagHome = await createTag(tokenA, 'home');
    tagEmpty = await createTag(tokenA, 'unused');
    tagDeleted = await createTag(tokenA, 'to-be-deleted');
    tagOfB = await createTag(tokenB, 'work'); // same NAME as A's tag, other vault

    ids.workGit = await createResource(tokenA, 'Git Forge', [tagWork]);
    ids.workMail = await createResource(tokenA, 'Mail Server', [tagWork, tagHome]);
    ids.homeGit = await createResource(tokenA, 'Git Home NAS', [tagHome]);
    ids.untagged = await createResource(tokenA, 'Git Untagged', []);
    ids.onDeleted = await createResource(tokenA, 'Old Thing', [tagDeleted]);
    ids.ofB = await createResource(tokenB, 'Git Forge of B', [tagOfB]);

    const del = await t.server.inject({
      method: 'DELETE',
      url: `/api/v1/tags/${tagDeleted}`,
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(del.statusCode).toBe(200);
  });

  afterAll(async () => {
    await t.close();
  });

  // ── AC1: filter alone ─────────────────────────────────────────────────────

  describe('filter[tag] alone', () => {
    it('sanity: without a filter the caller sees all of their own resources', async () => {
      expect(await listIds(tokenA, '')).toEqual(
        sorted(ids.workGit, ids.workMail, ids.homeGit, ids.untagged, ids.onDeleted),
      );
    });

    it('returns exactly the resources carrying the tag (bracket form)', async () => {
      expect(await listIds(tokenA, `${TAG_KEY}=${tagWork}`)).toEqual(sorted(ids.workGit, ids.workMail));
      expect(await listIds(tokenA, `${TAG_KEY}=${tagHome}`)).toEqual(sorted(ids.workMail, ids.homeGit));
    });

    it('also accepts the array form filter[]=tag:<uuid>', async () => {
      expect(await listIds(tokenA, `${ARRAY_KEY}=${encodeURIComponent(`tag:${tagWork}`)}`)).toEqual(
        sorted(ids.workGit, ids.workMail),
      );
    });

    it('every returned resource lists the tag in its tagIds', async () => {
      const res = await list(tokenA, `${TAG_KEY}=${tagHome}`);
      for (const r of (res.json() as ListBody).body.data) expect(r.tagIds).toContain(tagHome);
    });

    it('a tag of the caller carried by no resource gives an empty list', async () => {
      expect(await listIds(tokenA, `${TAG_KEY}=${tagEmpty}`)).toEqual([]);
    });

    it('a soft-deleted tag gives an empty list', async () => {
      expect(await listIds(tokenA, `${TAG_KEY}=${tagDeleted}`)).toEqual([]);
    });
  });

  // ── AC1: filter before pagination (t_f6aa420f: scan-order independent) ────
  // The list query has no ORDER BY, so page contents follow the DB scan order
  // of random resource ids. A "filter AFTER pagination" bug (page k = row k of
  // the UNFILTERED vault scan, kept only if it carries the tag) passes a
  // per_page=1 walk over tag X only when X's rows happen to come first in that
  // scan. This vault is split into two DISJOINT tags, P (2 rows) and Q (3
  // rows), covering every resource: the walk must pass for both, which would
  // need the same scan to start with P's rows AND with Q's rows — impossible.
  // So the spec fails under that bug whatever the row order (proof: the
  // mutants script in tests/evidence/t_f6aa420f/, Q1 run 10 times).

  describe('filter[tag] is applied before pagination (dedicated vault, disjoint tags)', () => {
    let tokenC = '';
    let tagP = '';
    let tagQ = '';
    const setP: string[] = [];
    const setQ: string[] = [];

    beforeAll(async () => {
      tokenC = await registerAndUnlock('c');
      tagP = await createTag(tokenC, 'p');
      tagQ = await createTag(tokenC, 'q');
      for (const n of ['P one', 'P two']) setP.push(await createResource(tokenC, n, [tagP]));
      for (const n of ['Q one', 'Q two', 'Q three']) setQ.push(await createResource(tokenC, n, [tagQ]));
    });

    const page = (tag: string, perPage: number, p: number) =>
      listIds(tokenC, `${TAG_KEY}=${tag}&per_page=${perPage}&page=${p}`);

    it('sanity: the two tags partition the whole vault', async () => {
      expect(await listIds(tokenC, '')).toEqual(sorted(...setP, ...setQ));
    });

    it.each([
      ['P', 2],
      ['Q', 3],
    ] as const)('per_page=1: tag %s fills pages 1..%i with one row each, then an empty page', async (which, n) => {
      const tag = which === 'P' ? tagP : tagQ;
      const expected = which === 'P' ? setP : setQ;
      const seen: string[] = [];
      for (let p = 1; p <= n; p++) {
        const ids = await page(tag, 1, p);
        expect(ids, `page ${p}`).toHaveLength(1);
        seen.push(...ids);
      }
      expect(sorted(...seen)).toEqual(sorted(...expected));
      expect(await page(tag, 1, n + 1)).toEqual([]);
    });

    it('per_page=2: tag Q gives 2 rows, then its last row, then an empty page', async () => {
      const p1 = await page(tagQ, 2, 1);
      const p2 = await page(tagQ, 2, 2);
      expect(p1).toHaveLength(2);
      expect(p2).toHaveLength(1);
      expect(sorted(...p1, ...p2)).toEqual(sorted(...setQ));
      expect(await page(tagQ, 2, 3)).toEqual([]);
    });
  });

  // ── AC1: combined with filter[search] (AND) ───────────────────────────────

  describe('filter[tag] combined with filter[search]', () => {
    it('returns only resources matching BOTH the tag and the search term', async () => {
      // "git" matches workGit, homeGit, untagged; tag work = workGit, workMail.
      expect(await listIds(tokenA, `${TAG_KEY}=${tagWork}&${SEARCH_KEY}=git`)).toEqual([ids.workGit]);
      expect(await listIds(tokenA, `${TAG_KEY}=${tagHome}&${SEARCH_KEY}=git`)).toEqual([ids.homeGit]);
    });

    it('is empty when the search matches only resources without the tag', async () => {
      expect(await listIds(tokenA, `${TAG_KEY}=${tagWork}&${SEARCH_KEY}=untagged`)).toEqual([]);
    });

    it('works the same with both filters in array form', async () => {
      const q = `${ARRAY_KEY}=${encodeURIComponent(`tag:${tagWork}`)}&${ARRAY_KEY}=${encodeURIComponent('search:mail')}`;
      expect(await listIds(tokenA, q)).toEqual([ids.workMail]);
    });
  });

  // ── AC1: another user's tag ───────────────────────────────────────────────

  describe("another user's tag", () => {
    it('positive control: the owner B sees their resource under their tag', async () => {
      expect(await listIds(tokenB, `${TAG_KEY}=${tagOfB}`)).toEqual([ids.ofB]);
    });

    it("gives the caller an empty 200 list, never B's resource", async () => {
      expect(await listIds(tokenA, `${TAG_KEY}=${tagOfB}`)).toEqual([]);
      expect(await listIds(tokenA, `${TAG_KEY}=${tagOfB}&${SEARCH_KEY}=git`)).toEqual([]);
    });

    it('answers exactly like an unknown tag id (same status, same body shape, no error)', async () => {
      const foreign = await list(tokenA, `${TAG_KEY}=${tagOfB}`);
      const unknown = await list(tokenA, `${TAG_KEY}=${randomUUID()}`);
      expect(foreign.statusCode).toBe(200);
      expect(unknown.statusCode).toBe(200);
      const strip = (r: typeof foreign) => {
        const j = r.json() as { header: Record<string, unknown>; body: unknown };
        const { id: _id, servertime: _st, ...header } = j.header;
        return { header, body: j.body };
      };
      expect(strip(foreign)).toEqual(strip(unknown));
      expect(foreign.body).not.toContain(ids.ofB);
      expect(foreign.body).not.toContain(tagOfB);
    });
  });

  // ── AC2: malformed tag id ─────────────────────────────────────────────────

  describe('malformed filter[tag]', () => {
    const cases: Array<[string, string]> = [
      ['not a uuid', 'not-a-uuid'],
      ['empty value', ''],
      ['uppercase (non-canonical) uuid', '0B6E3F0A-2C1D-4E5F-8A9B-0C1D2E3F4A5B'],
      ['uuid with trailing junk', '0b6e3f0a-2c1d-4e5f-8a9b-0c1d2e3f4a5b-x'],
      ['uuid without dashes', '0b6e3f0a2c1d4e5f8a9b0c1d2e3f4a5b'],
      ['SQL-looking value', "' OR 1=1 --"],
      ['uuid version 1', '0b6e3f0a-2c1d-1e5f-8a9b-0c1d2e3f4a5b'],
    ];

    it.each(cases)('%s → 400 on /filter[tag]', async (_label, value) => {
      const res = await list(tokenA, `${TAG_KEY}=${encodeURIComponent(value)}`);
      expect(res.statusCode).toBe(400);
      const errors = (res.json() as ErrorBody).body.errors;
      expect(errors).toHaveLength(1);
      expect(errors[0]!.field).toBe('/filter[tag]');
    });

    // t_f6aa420f (architect decision): the tag id is NOT trimmed. A real tag id
    // of the caller with surrounding whitespace is "anything else" for ADR-004
    // FilterTag → 400, never the filtered list a trim would give.
    it.each<[string, (id: string) => string]>([
      ['%20<uuid>%20 (bracket form)', (id) => `${TAG_KEY}=${encodeURIComponent(` ${id} `)}`],
      ['<uuid>%20 (trailing only)', (id) => `${TAG_KEY}=${id}%20`],
      ['%20<uuid> (leading only)', (id) => `${TAG_KEY}=%20${id}`],
      ['+<uuid>+ (form-encoded spaces)', (id) => `${TAG_KEY}=+${id}+`],
      ['<uuid>%09 (tab)', (id) => `${TAG_KEY}=${id}%09`],
      ['array form tag:%20<uuid>%20', (id) => `${ARRAY_KEY}=${encodeURIComponent(`tag: ${id} `)}`],
    ])('a padded tag id is refused: %s → 400 on /filter[tag]', async (_label, query) => {
      const res = await list(tokenA, query(tagWork));
      expect(res.statusCode).toBe(400);
      const errors = (res.json() as ErrorBody).body.errors;
      expect(errors).toHaveLength(1);
      expect(errors[0]!.field).toBe('/filter[tag]');
    });

    it('positive control: the same tag id unpadded gives the filtered list', async () => {
      expect(await listIds(tokenA, `${TAG_KEY}=${tagWork}`)).toEqual(sorted(ids.workGit, ids.workMail));
    });

    it('filter[search] is unchanged: a padded search term is still trimmed', async () => {
      const plain = await listIds(tokenA, `${SEARCH_KEY}=git`);
      expect(plain.length).toBeGreaterThan(0);
      expect(await listIds(tokenA, `${SEARCH_KEY}=${encodeURIComponent('  git  ')}`)).toEqual(plain);
    });

    it('array form filter[]=tag:<bad> → 400 on /filter[tag] too', async () => {
      const res = await list(tokenA, `${ARRAY_KEY}=${encodeURIComponent('tag:nope')}`);
      expect(res.statusCode).toBe(400);
      expect((res.json() as ErrorBody).body.errors[0]!.field).toBe('/filter[tag]');
    });

    it('a malformed tag is refused even when combined with a valid search', async () => {
      const res = await list(tokenA, `${TAG_KEY}=nope&${SEARCH_KEY}=git`);
      expect(res.statusCode).toBe(400);
      expect((res.json() as ErrorBody).body.errors[0]!.field).toBe('/filter[tag]');
    });

    it('more than one tag filter → 400 on /filter[tag] (a single tag is supported)', async () => {
      const res = await list(tokenA, `${TAG_KEY}=${tagWork}&${TAG_KEY}=${tagHome}`);
      expect(res.statusCode).toBe(400);
      expect((res.json() as ErrorBody).body.errors[0]!.field).toBe('/filter[tag]');
    });

    it('the 400 does not echo the submitted value', async () => {
      const res = await list(tokenA, `${TAG_KEY}=${encodeURIComponent('marker-zq81-not-uuid')}`);
      expect(res.statusCode).toBe(400);
      expect(res.body).not.toContain('marker-zq81');
    });

    it('still requires authentication (401 before filter validation)', async () => {
      const res = await t.server.inject({ method: 'GET', url: `/api/v1/resources?${TAG_KEY}=nope` });
      expect(res.statusCode).toBe(401);
    });
  });

  // ── AC1: defense in depth — junction rows written straight to the DB ─────
  // The API never writes these states (validateTagIds refuses foreign tags,
  // DELETE /tags removes junction rows), so they are planted directly to pin
  // the tag-side guards of the filter subquery.

  describe('defense in depth (states the API never writes, planted in the DB)', () => {
    it("a junction row pointing A's resource at B's tag still gives A an empty list", async () => {
      const probe = await createResource(tokenA, 'Cross Vault Probe', []);
      await t.db.insert(schema.resourceTags).values({ resourceId: probe, tagId: tagOfB });
      expect(await listIds(tokenA, `${TAG_KEY}=${tagOfB}`)).toEqual([]);
      // B's own view is unchanged (outer vault scope).
      expect(await listIds(tokenB, `${TAG_KEY}=${tagOfB}`)).toEqual([ids.ofB]);
    });

    it('a soft-deleted tag whose junction rows survived still gives an empty list', async () => {
      const ghost = await createTag(tokenA, 'ghost');
      const carrier = await createResource(tokenA, 'Ghost Carrier', [ghost]);
      expect(await listIds(tokenA, `${TAG_KEY}=${ghost}`)).toEqual([carrier]); // positive control
      await t.db.update(schema.tags).set({ deletedAt: new Date() }).where(eq(schema.tags.id, ghost));
      expect(await listIds(tokenA, `${TAG_KEY}=${ghost}`)).toEqual([]);
    });
  });

  // ── AC2: contract — the served OpenAPI document (generated from ADR-004) ──

  describe('contract (GET /openapi.json, generated from ADR-004)', () => {
    it('listResources documents filter[tag] (uuid v4 pattern), filter[search] and a 400', async () => {
      const res = await t.server.inject({ method: 'GET', url: '/openapi.json' });
      const doc = res.json() as {
        paths: Record<string, { get: { parameters: Array<{ $ref: string }>; responses: Record<string, unknown> } }>;
        components: { parameters: Record<string, { name: string; in: string; schema: { pattern?: string } }> };
      };
      const op = doc.paths['/resources']!.get;
      const params = op.parameters.map((p) => doc.components.parameters[p.$ref.split('/').pop()!]!);
      const tagParam = params.find((p) => p.name === 'filter[tag]');
      expect(tagParam).toMatchObject({ in: 'query' });
      expect(params.map((p) => p.name)).toContain('filter[search]');
      expect(op.responses['400']).toBeDefined();
      // The documented pattern is the one the route enforces.
      const pattern = new RegExp(tagParam!.schema.pattern!);
      expect(pattern.test(tagWork)).toBe(true);
      expect(pattern.test(tagWork.toUpperCase())).toBe(false);
      // t_f6aa420f: the documented contract says padding is not trimmed.
      expect(pattern.test(` ${tagWork} `)).toBe(false);
      expect((tagParam as unknown as { description: string }).description).toMatch(/never trimmed/);
    });
  });
});
