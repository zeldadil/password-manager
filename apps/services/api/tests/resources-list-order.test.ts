/** @fileoverview t_86bf8a0d: GET /api/v1/resources default order — integration tests.
 *
 * Test type: integration (real Fastify server via createServer(), real
 * migrated SQLite DB, resources created through POST /api/v1/resources and
 * re-encrypted through PATCH /api/v1/resources/:id).
 *
 * Defect: the list query had no ORDER BY, so SQLite served it through the
 * unique index uq_resources_vault_secret_iv (vault_id, secret_iv) and the list
 * came back in the order of the random secret IVs. A password edit draws a
 * fresh IV (ADR-010 §2), so the row moved in the list after every edit.
 *
 * Architect decision (ADR-004 listResources): default order is
 * `name COLLATE NOCASE ASC, id ASC` — a total order, with or without filters.
 *
 * Acceptance criteria covered:
 *  AC1 ORDER BY name COLLATE NOCASE, id — without filters, with filter[search],
 *      with filter[tag], with include_deleted=true.
 *  AC3 resources created out of order (names differing only by case, and
 *      identical names that only the id can separate); order checked page by
 *      page (per_page=1 and per_page=2) and again after re-encrypting secrets
 *      via PATCH (fresh IVs). The IVs are chosen so the IV order is the
 *      REVERSE of the expected order, so a missing ORDER BY is always visible.
 *      Negative control: the mutants script in tests/evidence/t_86bf8a0d/
 *      removes / weakens the ORDER BY and shows this file goes red.
 *
 * AR-4: synthetic data only — opaque base64 "ciphertexts", constructed IVs.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import './auth/test-env';
import { createTestServer, type TestServer } from './helpers/test-server';
import { syntheticAccount } from './helpers/pm-v1-register';
import { newResourceId } from './helpers/resource-fixtures';

const FAKE_SECRET_B64 = Buffer.from('synthetic-secret-payload-not-real').toString('base64');
const FAKE_TAG_B64 = Buffer.alloc(16, 0xcd).toString('base64');

const SEARCH_KEY = encodeURIComponent('filter[search]');
const TAG_KEY = encodeURIComponent('filter[tag]');

interface Row {
  id: string;
  name: string;
}
interface ListBody {
  body: { data: Row[] };
}

/** A 12-byte IV whose first byte is `lead`: IVs built with a decreasing lead
 * byte sort (as BLOBs, memcmp) in the reverse order of creation. The tail is
 * a run counter so the PATCH round never reuses an IV (ADR-010 §10). */
function ivWithLead(lead: number, round: number): string {
  const iv = Buffer.alloc(12, 0);
  iv[0] = lead;
  iv[11] = round;
  return iv.toString('base64');
}

/** The architect-decided order, recomputed independently of SQLite:
 * ASCII case-folded name (what COLLATE NOCASE does), then id. */
function expectedOrder(rows: Row[]): string[] {
  const fold = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
  return [...rows]
    .sort((a, b) => {
      const na = fold(a.name);
      const nb = fold(b.name);
      if (na !== nb) return na < nb ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .map((r) => r.id);
}

describe('t_86bf8a0d: GET /api/v1/resources default order (name NOCASE, id)', () => {
  let t: TestServer;
  let token = '';
  let tagId = '';
  const rows: Row[] = [];
  const tagged: Row[] = [];
  let deleted: Row | null = null;

  async function registerAndUnlock(): Promise<string> {
    const suffix = Math.random().toString(36).slice(2, 10);
    const account = syntheticAccount({
      email: `list-order-${suffix}@example.test`,
      username: `lorder${suffix}`,
    });
    const reg = await t.server.inject({ method: 'POST', url: '/auth/register', payload: account.registerBody });
    expect(reg.statusCode).toBe(201);
    const unlock = await t.server.inject({ method: 'POST', url: '/auth/unlock', payload: account.unlockBody() });
    expect(unlock.statusCode).toBe(200);
    return (unlock.json() as { accessToken: string }).accessToken;
  }

  async function create(name: string, iv: string, id: string, tagIds: string[] = []): Promise<Row> {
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
        secretIv: iv,
        secretTag: FAKE_TAG_B64,
        tagIds,
      },
    });
    expect(res.statusCode).toBe(201);
    return { id, name };
  }

  async function listIds(query: string): Promise<string[]> {
    const res = await t.server.inject({
      method: 'GET',
      url: `/api/v1/resources?${query}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    return (res.json() as ListBody).body.data.map((r) => r.id);
  }

  /** Walks every page of size `perPage` and concatenates them; also checks
   * the page after the last one is empty. */
  async function walk(perPage: number, extra = ''): Promise<string[]> {
    const out: string[] = [];
    for (let page = 1; page <= 50; page++) {
      const ids = await listIds(`per_page=${perPage}&page=${page}${extra}`);
      if (ids.length === 0) break;
      expect(ids.length).toBeLessThanOrEqual(perPage);
      out.push(...ids);
    }
    return out;
  }

  beforeAll(async () => {
    t = await createTestServer('pm-list-order-');
    token = await registerAndUnlock();

    const tagRes = await t.server.inject({
      method: 'POST',
      url: '/api/v1/tags',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'order-tag' },
    });
    expect(tagRes.statusCode).toBe(201);
    tagId = (tagRes.json() as { body: { id: string } }).body.id;

    // Pairs that tie on `name COLLATE NOCASE` (same name, or names differing
    // only by case): only the id tie-breaker separates them. Ids are fixed so
    // the member created LAST — which gets the LOWER IV below, so an
    // IV-ordered scan returns it first — has the HIGHER id and must come last.
    const twinLow = '00000000-0000-4000-8000-000000000001';
    const twinHigh = 'ffffffff-ffff-4fff-bfff-ffffffffffff';
    const alphaLow = '11111111-1111-4111-8111-111111111111';
    const alphaHigh = 'eeeeeeee-eeee-4eee-beee-eeeeeeeeeeee';
    const betaLow = '22222222-2222-4222-8222-222222222222';
    const betaHigh = 'dddddddd-dddd-4ddd-bddd-dddddddddddd';

    // Created in an order that differs from the expected one, and each with
    // a lower lead IV byte than the previous: the IV index order is the exact
    // reverse of the creation order. Names differ only by case in places.
    const spec: Array<[string, string, boolean]> = [
      ['alpha', alphaLow, true], // lower-case a
      ['Zulu', newResourceId(), false],
      ['beta', betaLow, true],
      ['ALPHA', alphaHigh, false], // equal to 'alpha' under NOCASE
      ['twin', twinLow, true],
      ['Charlie', newResourceId(), false],
      ['twin', twinHigh, true],
      ['Beta', betaHigh, false], // equal to 'beta' under NOCASE
      ['_under', newResourceId(), true], // '_' (0x5F) sorts between 'Z' and 'a' in BINARY, before letters in NOCASE
    ];
    let lead = 0xf0;
    for (const [name, id, withTag] of spec) {
      const row = await create(name, ivWithLead(lead, 0), id, withTag ? [tagId] : []);
      rows.push(row);
      if (withTag) tagged.push(row);
      lead -= 0x10;
    }

    // A soft-deleted resource, shown only with include_deleted=true.
    deleted = await create('Bravo-deleted', ivWithLead(0x05, 0), newResourceId());
    const del = await t.server.inject({
      method: 'DELETE',
      url: `/api/v1/resources/${deleted.id}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(del.statusCode).toBe(200);
  });

  afterAll(async () => {
    await t.close();
  });

  it('AC2: the served OpenAPI contract documents the default order', async () => {
    const res = await t.server.inject({ method: 'GET', url: '/openapi.json' });
    expect(res.statusCode).toBe(200);
    // ADR-004 paths are relative to the /api/v1 server URL.
    const doc = res.json() as { paths: Record<string, { get: { description: string } }> };
    const op = doc.paths['/resources'];
    expect(op.get.description).toContain('COLLATE NOCASE');
    expect(op.get.description).toMatch(/then\s+`id` ascending/);
  });

  it('the fixture really defeats IV order: IV order ≠ expected order', () => {
    // rows[] is in creation order == reverse IV order; neither may match.
    const created = rows.map((r) => r.id);
    expect(expectedOrder(rows)).not.toEqual(created);
    expect(expectedOrder(rows)).not.toEqual([...created].reverse());
  });

  it('AC1: unfiltered list is sorted by name COLLATE NOCASE, then id', async () => {
    expect(await listIds('per_page=100')).toEqual(expectedOrder(rows));
  });

  it('AC1: identical names are ordered by id ascending', async () => {
    const ids = await listIds('per_page=100');
    const low = ids.indexOf('00000000-0000-4000-8000-000000000001');
    const high = ids.indexOf('ffffffff-ffff-4fff-bfff-ffffffffffff');
    expect(low).toBeGreaterThanOrEqual(0);
    expect(high).toBe(low + 1);
  });

  it('AC1: names differing only by case are adjacent and tie-broken by id', async () => {
    const ids = await listIds('per_page=100');
    for (const folded of ['alpha', 'beta']) {
      const pair = rows.filter((r) => r.name.toLowerCase() === folded).map((r) => r.id).sort();
      const i = ids.indexOf(pair[0]);
      expect(ids[i + 1]).toBe(pair[1]);
    }
  });

  // Search also matches username/uri ('synthetic-user', 'https://example.test'),
  // so the terms use letters found in neither: 'b' hits the case-only pair
  // beta/Beta, 'w' hits the same-name twins.
  it.each(['b', 'w'])('AC1: filter[search]=%s keeps the default order', async (term) => {
    const hits = rows.filter((r) => r.name.toLowerCase().includes(term));
    expect(hits.length).toBe(2);
    expect(await listIds(`${SEARCH_KEY}=${term}&per_page=100`)).toEqual(expectedOrder(hits));
  });

  it('AC1: filter[tag] keeps the default order', async () => {
    expect(await listIds(`${TAG_KEY}=${tagId}&per_page=100`)).toEqual(expectedOrder(tagged));
  });

  it('AC1: include_deleted=true keeps the default order', async () => {
    expect(await listIds('include_deleted=true&per_page=100')).toEqual(expectedOrder([...rows, deleted!]));
  });

  it.each([1, 2, 4])('AC3: per_page=%i — pages concatenate to the full order, no gap or duplicate', async (perPage) => {
    expect(await walk(perPage)).toEqual(expectedOrder(rows));
  });

  it('AC3: per_page=2 with filter[tag] — pages follow the default order', async () => {
    expect(await walk(2, `&${TAG_KEY}=${tagId}`)).toEqual(expectedOrder(tagged));
  });

  it('AC3: order and pages are unchanged after every secret is re-encrypted (PATCH, fresh IVs)', async () => {
    const before = await walk(2);
    expect(before).toEqual(expectedOrder(rows));

    // Re-encrypt in creation order, flipping the IV order: the first created
    // now gets the LOWEST lead byte. An IV-ordered scan would reverse.
    let lead = 0x10;
    for (const r of rows) {
      const res = await t.server.inject({
        method: 'PATCH',
        url: `/api/v1/resources/${r.id}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { secretCiphertext: FAKE_SECRET_B64, secretIv: ivWithLead(lead, 1), secretTag: FAKE_TAG_B64 },
      });
      expect(res.statusCode).toBe(200);
      lead += 0x10;
    }

    expect(await walk(2)).toEqual(before);
    expect(await walk(1)).toEqual(before);
    expect(await listIds('per_page=100')).toEqual(before);
  });
});
