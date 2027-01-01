/** QA probe 2 for t_3dde3705 (PR #276) — NOT part of the deliverable.
 * Q3: malformed JSON body on /auth/unlock and /api/v1/resources (production
 *     entry). V8's SyntaxError message quotes the source text, and Fastify's
 *     JSON parser passes that error (400) to the error handler, which logs
 *     redactSecrets(error.message) at warn. Does a body fragment reach stdout?
 */
import { describe, it, expect } from 'vitest';
import './auth/test-env';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from '../src/schema';
import { openTestSqlite } from './helpers/test-sqlite';

const OUT = process.env.QA_PROBE_OUT!;
const log = (s: string) => appendFileSync(OUT, `${s}\n`);
const API_DIR = join(import.meta.dirname, '..');

async function boot() {
  const dir = mkdtempSync(join(tmpdir(), 'qa-t3dde-'));
  const dbPath = join(dir, 'main.db');
  const setup = openTestSqlite(dbPath);
  migrate(drizzle(setup, { schema }), { migrationsFolder: join(API_DIR, 'migrations') });
  setup.close();
  const env: NodeJS.ProcessEnv = {
    ...process.env, NODE_ENV: 'production', PORT: '0', HOST: '127.0.0.1', DATABASE_URL: dbPath,
    PRELOGIN_FAKE_KEY: randomBytes(32).toString('base64'),
    JWT_SECRET: `synthetic-signing-${randomBytes(16).toString('hex')}`,
    TRUST_PROXY: '203.0.113.10',
  };
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: API_DIR, env });
  let out = '';
  let err = '';
  child.stdout.on('data', (d: Buffer) => void (out += d.toString()));
  child.stderr.on('data', (d: Buffer) => void (err += d.toString()));
  const closed = new Promise((r) => child.once('close', r));
  const base = await new Promise<string>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no start\n${out}\n${err}`)), 15_000);
    const p = setInterval(() => {
      const m = / listening at (http:\/\/[^\s]+) /.exec(out);
      if (m) { clearTimeout(t); clearInterval(p); resolve(m[1]!); }
    }, 20);
  });
  return { base, out: () => out, err: () => err,
    stop: async () => { if (child.exitCode === null) child.kill('SIGTERM'); await closed; rmSync(dir, { recursive: true, force: true }); } };
}

async function raw(base: string, path: string, text: string) {
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: text });
  return res.status;
}

describe('QA-PROBE t_3dde3705 Q3', () => {
  it('malformed JSON bodies → does a body fragment reach the production log?', async () => {
    const app = await boot();
    try {
      // Synthetic markers shaped like the fields, NOT real values.
      const PROOF = `QAPROOFMARKER${randomBytes(9).toString('hex')}`;
      const EMAIL = 'qa-json-marker@example.test';
      const cases: Array<[string, string, string]> = [
        ['unlock, trailing garbage', '/auth/unlock', `{"email":"${EMAIL}","authProof":"${PROOF}"}x`],
        ['unlock, truncated', '/auth/unlock', `{"email":"${EMAIL}","authProof":"${PROOF}`],
        ['unlock, missing comma', '/auth/unlock', `{"email":"${EMAIL}" "authProof":"${PROOF}"}`],
        ['resources, bad token', '/api/v1/resources', `{"name":"qa-name-marker","secretIv":"${PROOF}",}`],
      ];
      for (const [label, path, text] of cases) log(`Q3 ${label}: status=${await raw(app.base, path, text)}`);
      await new Promise((r) => setTimeout(r, 300));
      await app.stop();
      const cap = app.out() + app.err();
      const lines = cap.split('\n').filter((l) => l.startsWith('{'));
      log(`jsonLines=${lines.length}`);
      log(`capture contains authProof marker: ${cap.includes(PROOF)}`);
      log(`capture contains email marker: ${cap.includes(EMAIL)}`);
      log(`capture contains name marker: ${cap.includes('qa-name-marker')}`);
      for (const l of lines) {
        const j = JSON.parse(l) as Record<string, unknown>;
        log(`line: level=${j.level} statusCode=${j.statusCode} route=${j.route} msg=${String(j.msg).replace(PROOF, '<PROOF-MARKER>')}`);
      }
      expect(true).toBe(true);
    } finally {
      await app.stop();
    }
  }, 60_000);
});
