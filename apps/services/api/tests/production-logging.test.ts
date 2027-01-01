/** @fileoverview t_3dde3705 — production logging (SEC-001 D4 / D5, Vector 4).
 *
 * Before this card the Fastify logger was OFF outside development, so in
 * production (src/index.ts calls createServer() with no options) the IV-reuse
 * security event and the 5xx lines were written nowhere (qa probe P1 of
 * t_72879f5b: 409 returned, 0 bytes on stdout/stderr).
 *
 *   AC1 production writes security events and 5xx lines to stdout as pino
 *       JSON, level warn or above, redacted: no request body, no
 *       Authorization header, no secret value; no info-level request lines.
 *   AC2 the REAL entry point (`tsx src/index.ts`, NODE_ENV=production, no
 *       logger option) writes the IV-reuse event, and a scan of the whole
 *       capture finds no token, proof, IV, tag, ciphertext or body value.
 *       An in-process production server (same default logger) covers the 5xx.
 *   The resolution table of src/logger.ts and the rule "every securityEvent
 *   is logged at warn or above" are pinned too.
 *
 * Test type: integration (spawned entry point over real HTTP, and in-process
 * createServer() on a real migrated SQLite file).
 * AR-4: synthetic data only — random bytes, documentation addresses (RFC 5737),
 * per-run synthetic signing and prelogin values.
 */

import { describe, it, expect, afterEach } from 'vitest';
import './auth/test-env';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from '../src/schema';
import { LOG_REDACTED, LOG_REDACT_PATHS, PRODUCTION_LOG_LEVEL, resolveLogger } from '../src/logger';
import { createTestServer, type TestServer } from './helpers/test-server';
import { openTestSqlite } from './helpers/test-sqlite';
import { syntheticAccount, type PmV1TestAccount } from './helpers/pm-v1-register';
import { freshIvB64, newResourceId } from './helpers/resource-fixtures';

const API_DIR = join(import.meta.dirname, '..');
const SIGNING_ENV = 'JWT_SECRET';
const KEY_ENV = 'PRELOGIN_FAKE_KEY';
const PROXY = '203.0.113.10';
const IV_EVENT = 'resource_secret_iv_reuse';
const PINO_WARN = 40;
const PINO_ERROR = 50;

const syntheticSigning = () => `synthetic-signing-${randomBytes(16).toString('hex')}`;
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

// ─── Shared fixtures and scanners ────────────────────────────────────────────

function resourceBody(iv: string, marker: string) {
  return {
    id: newResourceId(),
    name: marker,
    type: 'password-and-description',
    secretCiphertext: randomBytes(48).toString('base64'),
    secretIv: iv,
    secretTag: randomBytes(16).toString('base64'),
  };
}

/** Every value the capture must NOT contain, in base64 and (for bytes) hex. */
function forbiddenValues(
  acct: PmV1TestAccount,
  tokens: { accessToken: string; refreshToken: string },
  bodies: Array<ReturnType<typeof resourceBody>>,
): Map<string, string> {
  const out = new Map<string, string>();
  const addBytes = (label: string, b64: string) => {
    out.set(`${label} (base64)`, b64);
    out.set(`${label} (hex)`, Buffer.from(b64, 'base64').toString('hex'));
  };
  const r = acct.registerBody;
  for (const k of ['salt', 'verifierSecret', 'authProof', 'vaultKeyEncrypted', 'vaultKeyIv', 'vaultKeyTag'] as const) {
    addBytes(`register.${k}`, r[k]);
  }
  out.set('register.email', r.email);
  out.set('access token', tokens.accessToken);
  out.set('refresh token', tokens.refreshToken);
  bodies.forEach((b, i) => {
    addBytes(`resource[${i}].secretIv`, b.secretIv);
    addBytes(`resource[${i}].secretTag`, b.secretTag);
    addBytes(`resource[${i}].secretCiphertext`, b.secretCiphertext);
    out.set(`resource[${i}].name (body value)`, b.name);
  });
  return out;
}

/** Labels of the forbidden values found in `capture`, plus header traces. */
function leaks(capture: string, forbidden: Map<string, string>): string[] {
  const found = [...forbidden].filter(([, v]) => v.length > 0 && capture.includes(v)).map(([l]) => l);
  if (/authorization/i.test(capture)) found.push('"authorization" header name');
  if (/bearer/i.test(capture)) found.push('"Bearer" scheme');
  return found;
}

function jsonLines(capture: string): Array<Record<string, unknown>> {
  return capture
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

// ─── resolveLogger table ─────────────────────────────────────────────────────

describe('t_3dde3705: resolveLogger — production logs, test stays quiet', () => {
  it.each(['production', 'staging', 'prod'])('NODE_ENV=%s, no option → pino JSON on process.stdout, level warn, redacted', (env) => {
    const opt = resolveLogger(undefined, env) as Record<string, unknown>;
    expect(opt).toMatchObject({ level: 'warn' });
    expect(PRODUCTION_LOG_LEVEL).toBe('warn');
    expect(opt.stream).toBe(process.stdout);
    expect(opt.redact).toEqual({ paths: [...LOG_REDACT_PATHS], censor: LOG_REDACTED });
    for (const p of ['req.headers.authorization', 'req.headers.cookie', 'req.body', 'body']) {
      expect(LOG_REDACT_PATHS).toContain(p);
    }
  });

  it('NODE_ENV=development → Fastify default logger (unchanged)', () => {
    expect(resolveLogger(undefined, 'development')).toBe(true);
  });

  it('NODE_ENV=test → off (suites that assert on lines pass their own stream)', () => {
    expect(resolveLogger(undefined, 'test')).toBe(false);
  });

  it('an explicit option always wins, in every environment', () => {
    const stream = { write: () => undefined };
    for (const env of ['production', 'development', 'test']) {
      expect(resolveLogger(false, env)).toBe(false);
      expect(resolveLogger({ level: 'trace', stream }, env)).toEqual({ level: 'trace', stream });
    }
  });

  it('NODE_ENV unset defaults to development (config.ts semantics)', () => {
    setEnv('NODE_ENV', undefined);
    expect(resolveLogger(undefined)).toBe(true);
    setEnv('NODE_ENV', 'production');
    expect(resolveLogger(undefined)).toMatchObject({ level: 'warn' });
  });
});

// ─── Every securityEvent is logged at warn or above ──────────────────────────

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? sourceFiles(p) : p.endsWith('.ts') ? [p] : [];
  });
}

describe('t_3dde3705 AC1: every securityEvent call site logs at warn or above', () => {
  it('each `{ securityEvent: … }` log object goes through .warn/.error/.fatal (never info/debug/trace)', () => {
    const sites: Array<{ file: string; level: string }> = [];
    let objects = 0;
    for (const file of sourceFiles(join(API_DIR, 'src'))) {
      const src = readFileSync(file, 'utf-8');
      objects += (src.match(/\{\s*securityEvent\s*:/g) ?? []).length;
      for (const m of src.matchAll(/\.(trace|debug|info|warn|error|fatal)\(\s*\{\s*securityEvent\s*:/g)) {
        sites.push({ file, level: m[1]! });
      }
    }
    expect(sites.length).toBeGreaterThan(0);
    // No securityEvent object outside a recognised log call (e.g. built in a
    // variable and logged at some other level).
    expect(sites.length).toBe(objects);
    for (const s of sites) expect(['warn', 'error', 'fatal'], `${s.file}: .${s.level}(`).toContain(s.level);
  });
});

// ─── AC2 — the real entry point, production ──────────────────────────────────

interface Booted {
  base: string;
  stdout: () => string;
  stderr: () => string;
  stop: () => Promise<void>;
}

/** Migrates a temp DB, then boots `tsx src/index.ts` with NODE_ENV=production
 * exactly as the Docker image does (no logger option exists on that path). */
async function bootProduction(): Promise<Booted> {
  const dir = mkdtempSync(join(tmpdir(), 'pm-t3dde3705-main-'));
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
    [KEY_ENV]: validPreloginKey(),
    [SIGNING_ENV]: syntheticSigning(),
    TRUST_PROXY: PROXY,
  };
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: API_DIR, env });
  let out = '';
  let err = '';
  child.stdout.on('data', (d: Buffer) => void (out += d.toString()));
  child.stderr.on('data', (d: Buffer) => void (err += d.toString()));
  const closed = new Promise((r) => child.once('close', r));
  const stop = async () => {
    if (child.exitCode === null) child.kill('SIGTERM');
    await closed;
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    const base = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`entry point did not start:\n${out}\n${err}`)), 15_000);
      const poll = setInterval(() => {
        const m = / listening at (http:\/\/[^\s]+) /.exec(out);
        if (m) {
          clearTimeout(timer);
          clearInterval(poll);
          resolve(m[1]!);
        }
      }, 20);
      child.once('exit', (code) => {
        clearTimeout(timer);
        clearInterval(poll);
        reject(new Error(`entry point exited (${code}):\n${out}\n${err}`));
      });
    });
    return { base, stdout: () => out, stderr: () => err, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

async function http(base: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

describe('t_3dde3705 AC2: real entry point in production writes the IV-reuse event, redacted', () => {
  it('second POST with the same secretIv → 409, one warn JSON event on stdout, nothing secret in the capture', async () => {
    const app = await bootProduction();
    try {
      const acct = syntheticAccount({ email: 'prodlog-entry@example.test', username: 'prodlogentry' });
      expect((await http(app.base, 'POST', '/auth/register', acct.registerBody)).status).toBe(201);
      const unlock = await http(app.base, 'POST', '/auth/unlock', acct.unlockBody());
      expect(unlock.status).toBe(200);
      const tokens = unlock.json as unknown as { accessToken: string; refreshToken: string };
      const auth = { authorization: `Bearer ${tokens.accessToken}` };

      const iv = freshIvB64();
      const first = resourceBody(iv, `body-marker-${randomBytes(8).toString('hex')}`);
      const second = resourceBody(iv, `body-marker-${randomBytes(8).toString('hex')}`);
      expect((await http(app.base, 'POST', '/api/v1/resources', first, auth)).status).toBe(201);
      const res = await http(app.base, 'POST', '/api/v1/resources', second, auth);
      expect(res.status).toBe(409);

      // Give the pipe a moment: the line is written before the reply is sent,
      // but the parent reads it asynchronously.
      const deadline = Date.now() + 5_000;
      while (!app.stdout().includes(IV_EVENT) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));

      const stdout = app.stdout();
      const lines = jsonLines(stdout);
      const events = lines.filter((l) => l.securityEvent === IV_EVENT);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ level: PINO_WARN, operation: 'create', resourceId: second.id });
      expect(typeof events[0]!.userId).toBe('string');
      expect(typeof events[0]!.vaultId).toBe('string');
      // The 409 itself goes through the error handler: one warn line, route pattern only.
      expect(lines.filter((l) => l.statusCode === 409)).toEqual([
        expect.objectContaining({ level: PINO_WARN, method: 'POST', route: '/api/v1/resources' }),
      ]);

      // Production level is warn: no info request lines (URL, client address).
      expect(lines.every((l) => (l.level as number) >= PINO_WARN)).toBe(true);
      expect(stdout).not.toContain('incoming request');
      expect(stdout).not.toContain('request completed');
      // Every stdout line is pino JSON, except the plain startup banner.
      for (const l of stdout.split('\n').filter(Boolean)) {
        if (!l.startsWith('{')) expect(l).toMatch(/^\[api\] .* listening at /);
      }

      await app.stop();
      const capture = app.stdout() + app.stderr();
      expect(leaks(capture, forbiddenValues(acct, tokens, [first, second]))).toEqual([]);
    } finally {
      await app.stop();
    }
  }, 30_000);
});

// ─── AC1 / AC2 — in-process production server: 5xx + redaction ───────────────

/** Captures process.stdout/stderr writes from BEFORE createServer() (so a line
 * written at plugin registration is scanned too) until restore(). */
function captureOutput() {
  const chunks: string[] = [];
  const origOut = process.stdout.write;
  const origErr = process.stderr.write;
  const sink = ((chunk: string | Uint8Array) => {
    chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString());
    return true;
  }) as typeof process.stdout.write;
  process.stdout.write = sink;
  process.stderr.write = sink;
  return {
    text: () => chunks.join(''),
    restore: () => {
      process.stdout.write = origOut;
      process.stderr.write = origErr;
    },
  };
}

describe('t_3dde3705 AC1: in-process production server (default logger) — 5xx, IV event, redaction', () => {
  it('5xx → one error-level JSON line with status, method and route pattern; no message secret, no stack, no body, no header', async () => {
    setEnv('NODE_ENV', 'production');
    setEnv(KEY_ENV, validPreloginKey());
    setEnv(SIGNING_ENV, syntheticSigning());
    setEnv('TRUST_PROXY', PROXY);
    const fakeToken = `${'1'.repeat(9)}:${randomBytes(24).toString('base64url')}`;
    const bodyMarker = `body-marker-${randomBytes(8).toString('hex')}`;
    const headerMarker = `Bearer hdr${randomBytes(16).toString('hex')}`;
    const cap = captureOutput();
    try {
      current = await createTestServer('pm-t3dde3705-5xx-', {}, (s) => {
        s.post('/__t3dde3705/boom/:id', async () => {
          throw new Error(`database exploded near ${fakeToken}`);
        });
      });
      const res = await current.server.inject({
        method: 'POST',
        url: '/__t3dde3705/boom/some-id?q=query-marker',
        headers: { authorization: headerMarker, cookie: `sid=${bodyMarker}` },
        payload: { note: bodyMarker },
      });
      expect(res.statusCode).toBe(500);
    } finally {
      cap.restore();
    }
    const capture = cap.text();
    const lines = jsonLines(capture);
    const errors = lines.filter((l) => l.statusCode === 500);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ level: PINO_ERROR, method: 'POST', route: '/__t3dde3705/boom/:id' });
    expect(errors[0]!.msg).toContain('<REDACTED>');
    expect(errors[0]).not.toHaveProperty('stack');
    expect(errors[0]).not.toHaveProperty('err');
    for (const v of [fakeToken, bodyMarker, headerMarker, 'query-marker', 'some-id']) expect(capture).not.toContain(v);
    expect(capture).not.toMatch(/authorization|cookie/i);
    expect(lines.every((l) => (l.level as number) >= PINO_WARN)).toBe(true);
  });

  it('IV reuse → warn JSON event on process.stdout; the capture holds no token, proof, IV, tag or ciphertext', async () => {
    setEnv('NODE_ENV', 'production');
    setEnv(KEY_ENV, validPreloginKey());
    setEnv(SIGNING_ENV, syntheticSigning());
    setEnv('TRUST_PROXY', PROXY);
    const cap = captureOutput();
    let acct: PmV1TestAccount;
    let tokens: { accessToken: string; refreshToken: string };
    const iv = freshIvB64();
    const first = resourceBody(iv, `body-marker-${randomBytes(8).toString('hex')}`);
    const second = resourceBody(iv, `body-marker-${randomBytes(8).toString('hex')}`);
    try {
      current = await createTestServer('pm-t3dde3705-iv-', {});
      acct = syntheticAccount({ email: 'prodlog-inproc@example.test', username: 'prodloginproc' });
      expect((await current.server.inject({ method: 'POST', url: '/auth/register', payload: acct.registerBody })).statusCode).toBe(201);
      const unlock = await current.server.inject({ method: 'POST', url: '/auth/unlock', payload: acct.unlockBody() });
      expect(unlock.statusCode).toBe(200);
      tokens = unlock.json() as { accessToken: string; refreshToken: string };
      const headers = { authorization: `Bearer ${tokens.accessToken}` };
      expect((await current.server.inject({ method: 'POST', url: '/api/v1/resources', headers, payload: first })).statusCode).toBe(201);
      expect((await current.server.inject({ method: 'POST', url: '/api/v1/resources', headers, payload: second })).statusCode).toBe(409);
    } finally {
      cap.restore();
    }
    const capture = cap.text();
    const events = jsonLines(capture).filter((l) => l.securityEvent === IV_EVENT);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ level: PINO_WARN, operation: 'create', resourceId: second.id });
    expect(leaks(capture, forbiddenValues(acct!, tokens!, [first, second]))).toEqual([]);
  });

  it('redaction paths hold: a future log of headers or a body is censored, not written', async () => {
    setEnv('NODE_ENV', 'production');
    setEnv(KEY_ENV, validPreloginKey());
    setEnv(SIGNING_ENV, syntheticSigning());
    setEnv('TRUST_PROXY', PROXY);
    const headerMarker = `Bearer hdr${randomBytes(16).toString('hex')}`;
    const bodyMarker = `body-marker-${randomBytes(8).toString('hex')}`;
    const cap = captureOutput();
    try {
      current = await createTestServer('pm-t3dde3705-redact-', {}, (s) => {
        s.post('/__t3dde3705/careless', async (request) => {
          // What a careless future call site might write.
          request.log.warn({ req: { headers: request.headers, body: request.body }, body: request.body }, 'careless');
          request.log.warn({ headers: request.headers }, 'careless headers');
          return { ok: true };
        });
      });
      const res = await current.server.inject({
        method: 'POST',
        url: '/__t3dde3705/careless',
        headers: { authorization: headerMarker, cookie: `sid=${bodyMarker}` },
        payload: { secretIv: bodyMarker },
      });
      expect(res.statusCode).toBe(200);
    } finally {
      cap.restore();
    }
    const capture = cap.text();
    expect(capture).toContain('careless');
    expect(capture).toContain(LOG_REDACTED);
    expect(capture).not.toContain(headerMarker);
    expect(capture).not.toContain(bodyMarker);
  });
});
