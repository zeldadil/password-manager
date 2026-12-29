// QA HTTP probes for PR #178 (t_d3d7ac3d) — edge cases not in the PR's spec.
// Placed temporarily under tests/ (removed by run-probes.sh) so it shares the
// PR's own test setup. Synthetic data only.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import './auth/test-env';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from '../src/schema';
import { createServer } from '../src/server';
import { setTestDbOverride } from '../src/db';
import { mkdtempSync, appendFileSync } from 'node:fs';
const out = (...a: unknown[]) => appendFileSync(process.env.QA_PROBE_OUT as string, a.map(String).join(' ') + '\n');
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syntheticRegisterBody } from './helpers/pm-v1-register';

const dbPath = join(mkdtempSync(join(tmpdir(), 'qa-probe-')), 't.db');
let server: ReturnType<typeof createServer>;
let raw: Database.Database;
const logs: string[] = [];
beforeAll(async () => {
  const s = new Database(dbPath);
  migrate(drizzle(s, { schema }), { migrationsFolder: `${import.meta.dirname}/../migrations` });
  s.close();
  raw = new Database(dbPath);
  setTestDbOverride(drizzle(raw, { schema }));
  server = createServer({ logger: { level: 'trace', stream: { write: (m: string) => void logs.push(m) } } });
  await server.ready();
});
afterAll(async () => { await server.close(); });

const post = (payload: string | object, ct = 'application/json') =>
  server.inject({ method: 'POST', url: '/auth/register', payload, headers: { 'content-type': ct } });
const count = () => (raw.prepare('SELECT COUNT(*) n FROM users').get() as { n: number }).n;

describe('QA probes', () => {
  it('P1 __proto__ key (raw JSON) is rejected 400, no row', async () => {
    const b = JSON.stringify(syntheticRegisterBody({ email: 'p1@example.test', username: 'p1user' }));
    const r = await post(b.replace('{', '{"__proto__":{"admin":true},'));
    out('P1', r.statusCode, r.body.slice(0, 160));
    expect(r.statusCode).toBe(400);
    expect(count()).toBe(0);
  });
  it('P2 constructor key is rejected 400', async () => {
    const r = await post({ ...syntheticRegisterBody({ email: 'p2@example.test', username: 'p2user' }), constructor: { prototype: {} } });
    out('P2', r.statusCode, r.body.slice(0, 160));
    expect(r.statusCode).toBe(400);
  });
  it('P3 kdfParams with __proto__ inside (raw JSON) rejected', async () => {
    const b = JSON.stringify(syntheticRegisterBody({ email: 'p3@example.test', username: 'p3user' }));
    const r = await post(b.replace('"kdfParams":{', '"kdfParams":{"__proto__":{"x":1},'));
    out('P3', r.statusCode, r.body.slice(0, 160));
    expect(r.statusCode).toBe(400);
  });
  it('P4 legacy password + authProof on 400 path: authProof absent from logs', async () => {
    const body = { ...syntheticRegisterBody({ email: 'p4@example.test', username: 'p4user' }), password: 'legacy-pw-p4' };
    const start = logs.length;
    const r = await post(body);
    const cap = logs.slice(start).join('\n');
    out('P4', r.statusCode, 'loglines', logs.length - start);
    expect(r.statusCode).toBe(400);
    expect(cap).toContain('"statusCode":400');
    const proof = Buffer.from(body.authProof, 'base64');
    for (const e of [proof.toString('base64'), proof.toString('hex')]) expect(cap.includes(e)).toBe(false);
    expect(cap.includes('legacy-pw-p4')).toBe(false);
  });
  it('P5 text/plain content type with JSON body → 415, no row', async () => {
    const r = await post(JSON.stringify(syntheticRegisterBody({ email: 'p5@example.test', username: 'p5user' })), 'text/plain');
    out('P5', r.statusCode);
    expect([400, 415]).toContain(r.statusCode);
  });
  it('P6 username shaped like an e-mail is accepted (observation, cross-namespace identifier)', async () => {
    const r = await post(syntheticRegisterBody({ email: 'p6@example.test', username: 'victim@example.test' }));
    out('P6', r.statusCode, r.body);
    const r2 = await post(syntheticRegisterBody({ email: 'victim@example.test', username: 'victimuser' }));
    out('P6b', r2.statusCode, r2.body);
  });
  it('P7 very long email accepted? (no max length)', async () => {
    const r = await post(syntheticRegisterBody({ email: `${'a'.repeat(5000)}@example.test`, username: 'p7user' }));
    out('P7', r.statusCode);
  });
  it('P8 duplicate key in raw JSON: last value wins, still validated', async () => {
    const b = JSON.stringify(syntheticRegisterBody({ email: 'p8@example.test', username: 'p8user' }));
    const r = await post(b.replace('{', '{"salt":"AAAA",'));
    out('P8', r.statusCode);
  });
  it('P9 email with trailing space / unicode case', async () => {
    const r = await post(syntheticRegisterBody({ email: 'p9@example.test ', username: 'p9user' }));
    out('P9', r.statusCode);
    expect(r.statusCode).toBe(400);
  });
  it('P10 username with leading/trailing spaces accepted?', async () => {
    const r = await post(syntheticRegisterBody({ email: 'p10@example.test', username: ' p10user ' }));
    out('P10', r.statusCode, r.body);
  });
});
