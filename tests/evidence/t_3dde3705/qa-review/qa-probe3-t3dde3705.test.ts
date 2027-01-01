/** QA probe for t_3dde3705 (PR #276) — NOT part of the deliverable.
 * Q1: real entry point, NODE_ENV=production. Another process holds an
 *     EXCLUSIVE lock on the SQLite file (e.g. an operator backup), so the
 *     server's INSERT fails with SQLITE_BUSY after better-sqlite3's default 5 s
 *     timeout. drizzle-orm 0.45 wraps it in DrizzleQueryError whose MESSAGE is
 *     "Failed query: <sql>\nparams: <params>". The error handler logs
 *     redactSecrets(error.message) at level error → what reaches stdout?
 *     Secret bytes are chosen printable so a verbatim copy is detectable.
 * Q2: same, POST /auth/register under the lock (email, username, verifier).
 * Output: appendFileSync(process.env.QA_PROBE_OUT).
 */
import { describe, it, expect } from 'vitest';
import './auth/test-env';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from '../src/schema';
import { openTestSqlite } from './helpers/test-sqlite';
import { syntheticAccount } from './helpers/pm-v1-register';
import { newResourceId } from './helpers/resource-fixtures';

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
    ...process.env,
    NODE_ENV: 'production',
    PORT: '0',
    HOST: '127.0.0.1',
    DATABASE_URL: dbPath,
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
  return {
    base, dbPath,
    out: () => out, err: () => err,
    stop: async () => { if (child.exitCode === null) child.kill('SIGTERM'); await closed; rmSync(dir, { recursive: true, force: true }); },
  };
}

async function http(base: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const b64 = (s: string) => Buffer.from(s, 'ascii').toString('base64');

describe('QA-PROBE t_3dde3705', () => {
  it('Q1/Q2: DB failure (SQLITE_BUSY) in production → what the 5xx line carries', async () => {
    const app = await boot();
    try {
      const acct = syntheticAccount({ email: 'qa-probe-leak@example.test', username: 'qaprobeleak' });
      expect((await http(app.base, 'POST', '/auth/register', acct.registerBody)).status).toBe(201);
      const unlock = await http(app.base, 'POST', '/auth/unlock', acct.unlockBody());
      log(`unlock status=${unlock.status}`);
      const { accessToken } = unlock.json as { accessToken: string };
      const auth = { authorization: `Bearer ${accessToken}` };

      const IV = 'QAIVMARK1234'; // 12 printable bytes
      const TAG = 'QATAGMARKER12345'; // 16 printable bytes
      const CT = 'QA-CIPHERTEXT-SECRET-MARKER-0123456789ab'; // printable
      const NAME = `qa-name-marker-${randomBytes(6).toString('hex')}`;
      const body = { id: newResourceId(), name: NAME, type: 'password-and-description', secretCiphertext: b64(CT), secretIv: b64(IV), secretTag: b64(TAG) };

      // Another process-level connection holds the write lock.
      const locker = new Database(app.dbPath);
      locker.exec('BEGIN EXCLUSIVE');
      const t0 = Date.now();
      const res = await http(app.base, 'POST', '/api/v1/resources', body, auth);
      log(`Q1 status=${res.status} elapsedMs=${Date.now() - t0}`);

      const acct2 = syntheticAccount({ email: 'qa-probe-pii@example.test', username: 'qaprobepii' });
      const reg = await http(app.base, 'POST', '/auth/register', acct2.registerBody);
      log(`Q2 status=${reg.status}`);
      locker.exec('ROLLBACK');
      locker.close();

      await new Promise((r) => setTimeout(r, 300));
      await app.stop();
      const cap = app.out() + app.err();
      const lines = cap.split('\n').filter((l) => l.startsWith('{'));
      const five = lines;
      log(`stdout+stderr bytes=${cap.length} jsonLines=${lines.length} 5xxLines=${five.length}`);
      for (const [label, v] of [
        ['resource name (body value)', NAME], ['secretIv bytes', IV], ['secretTag bytes', TAG], ['secretCiphertext bytes', CT],
        ['register1 email', 'qa-probe-leak@example.test'], ['register2 email', 'qa-probe-pii@example.test'], ['register2 username', 'qaprobepii'],
        ['access token', accessToken], ['"params:" (drizzle)', 'params:'], ['"Failed query"', 'Failed query'],
      ] as const) log(`contains ${label}: ${cap.includes(v)}`);
      // Redacted copy of each 5xx line (markers kept: they are synthetic; random bytes shown only as counts)
      for (const l of five) {
        const j = JSON.parse(l) as Record<string, unknown>;
        const msg = String(j.msg);
        log(`5xx line: level=${j.level} statusCode=${j.statusCode} route=${j.route} msgLength=${msg.length} U+FFFD=${(msg.match(/\uFFFD/g) ?? []).length}`);
        log(`  msg(first 700, non-ASCII→?): ${msg.slice(0, 700).replace(/[^\x20-\x7e\n]/g, '?')}`);
      }
    } finally {
      await app.stop();
    }
  }, 60_000);
});
