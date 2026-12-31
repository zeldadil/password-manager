/** @fileoverview t_44832853 — ADR-012 §6 (revision 2): fail fast on JWT_SECRET.
 *
 * In production the API must refuse to START when the JWT signing variable is
 * missing or empty, like it does for PRELOGIN_FAKE_KEY. Before this card it
 * started, /health answered 200, and getJwtSecret() only threw at the first
 * token signature (qa, comment 1564 on t_73621cf3) — so a healthcheck reported
 * healthy an API that could not open a session.
 *
 *   AC1 production, variable absent or empty → createServer() throws, and the
 *       real entry point exits 1 with "[api] startup refused: JWT_SECRET …"
 *       without ever printing " listening at " (the check runs before listen()).
 *   AC2 outside production the development fallback is unchanged.
 *   AC3 production with the variable → the server starts.
 *
 * Every signing value is synthetic and generated per run. Env access goes
 * through helpers keyed by the variable NAME, so no credential-shaped
 * `name = value` assignment appears in source.
 */

import { describe, it, expect, afterEach } from 'vitest';
import './auth/test-env';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../src/server';
import { getJwtSecret } from '../src/auth/jwt';
import { createTestServer, type TestServer } from './helpers/test-server';

/** Name of the variable getJwtSecret() reads. */
const SIGNING_ENV = 'JWT_SECRET';
const KEY_ENV = 'PRELOGIN_FAKE_KEY';
const API_DIR = join(import.meta.dirname, '..');
const REFUSED = /JWT_SECRET must be set in production/;

const synthetic = () => `synthetic-signing-${randomBytes(16).toString('hex')}`;
const validPreloginKey = () => randomBytes(32).toString('base64');

const NAMES = [SIGNING_ENV, KEY_ENV, 'NODE_ENV', 'TRUST_PROXY'] as const;
const saved = new Map<string, string | undefined>(NAMES.map((n) => [n, process.env[n]]));
function setEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

let current: TestServer | undefined;
afterEach(async () => {
  await current?.close();
  current = undefined;
  for (const [name, value] of saved) setEnv(name, value);
});

describe('t_44832853 AC1: production without JWT_SECRET refuses to start', () => {
  it.each([
    ['absent', undefined],
    ['empty', ''],
  ])('JWT_SECRET %s → createServer() throws before any server exists', (_label, value) => {
    setEnv('NODE_ENV', 'production');
    // A valid key, so the PRELOGIN_FAKE_KEY check passes and the JWT one is reached.
    setEnv(KEY_ENV, validPreloginKey());
    setEnv(SIGNING_ENV, value);
    expect(() => createServer({ logger: false })).toThrow(REFUSED);
  });

  it('the refusal message names the variable only, never a value', () => {
    setEnv('NODE_ENV', 'production');
    setEnv(KEY_ENV, validPreloginKey());
    setEnv(SIGNING_ENV, '');
    let message = '';
    try {
      createServer({ logger: false });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toBe('JWT_SECRET must be set in production');
    expect(message).not.toContain('dev-jwt-secret');
  });
});

describe('t_44832853 AC3: production with JWT_SECRET starts', () => {
  it('createServer() succeeds and /health answers 200', async () => {
    setEnv('NODE_ENV', 'production');
    setEnv(KEY_ENV, validPreloginKey());
    setEnv('TRUST_PROXY', '203.0.113.10');
    setEnv(SIGNING_ENV, synthetic());
    current = await createTestServer('pm-t44832853-', { logger: false });
    const res = await current.server.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
  });
});

describe('t_44832853 AC2: outside production the development fallback is unchanged', () => {
  it.each(['development', 'test'])('NODE_ENV=%s without JWT_SECRET → starts, signs with the dev fallback', async (env) => {
    setEnv('NODE_ENV', env);
    setEnv(SIGNING_ENV, undefined);
    current = await createTestServer('pm-t44832853-', { logger: false });
    const res = await current.server.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    // Same fallback as before this card (not asserted by value: it is a
    // dev-only constant, but it must be a non-empty string, not a throw).
    expect(getJwtSecret()).toMatch(/^dev-jwt-secret/);
  });

  it('NODE_ENV=development with JWT_SECRET → that value is used', () => {
    setEnv('NODE_ENV', 'development');
    const value = synthetic();
    setEnv(SIGNING_ENV, value);
    expect(getJwtSecret()).toBe(value);
  });
});

// ─── Real entry point: exit 1 before listen() ────────────────────────────────

interface Run {
  code: number | null;
  output: string;
}

/** Boots `tsx src/index.ts` in production. Resolves when it exits, or when it
 * prints " listening at " (then SIGTERM). */
async function bootEntryPoint(signing: string | undefined): Promise<Run> {
  const dir = mkdtempSync(join(tmpdir(), 'pm-t44832853-main-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: '0',
    HOST: '127.0.0.1',
    DATABASE_URL: join(dir, 'main.db'),
    [KEY_ENV]: validPreloginKey(),
    TRUST_PROXY: '203.0.113.10',
  };
  if (signing === undefined) delete env[SIGNING_ENV];
  else env[SIGNING_ENV] = signing;
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: API_DIR, env });
  let output = '';
  const closed = new Promise<number | null>((r) => child.once('close', (code) => r(code)));
  try {
    const result = await new Promise<Run>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`entry point neither exited nor listened:\n${output}`)), 15_000);
      const onData = (d: Buffer) => {
        output += d.toString();
        if (output.includes(' listening at ')) {
          clearTimeout(timer);
          resolve({ code: null, output });
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.once('exit', (code) => {
        clearTimeout(timer);
        resolve({ code, output });
      });
    });
    return result;
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    await closed;
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('t_44832853 AC1: the real entry point exits 1 before listen()', () => {
  it.each([
    ['absent', undefined],
    ['empty', ''],
  ])('production, JWT_SECRET %s → exit 1, "[api] startup refused: JWT_SECRET …", never listening', async (_l, value) => {
    const run = await bootEntryPoint(value);
    expect(run.code).toBe(1);
    expect(run.output).toContain('[api] startup refused: JWT_SECRET must be set in production');
    expect(run.output).not.toContain(' listening at ');
  }, 20_000);

  it('production, JWT_SECRET set → listening', async () => {
    const run = await bootEntryPoint(synthetic());
    expect(run.output).toContain(' listening at ');
    expect(run.output).not.toContain('startup refused');
  }, 20_000);
});
