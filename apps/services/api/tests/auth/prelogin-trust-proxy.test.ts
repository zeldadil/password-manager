/** @fileoverview t_61eb3e4a — per-IP prelogin limit behind a reverse proxy,
 * ADR-008 Part C §11 (clarifies A §6.3; decision t_801ef085).
 *
 * Test type: integration (real Fastify server from createServer(), real
 * migrated SQLite DB, real Fastify `trustProxy` resolution of X-Forwarded-For).
 *
 *   AC1 — TRUST_PROXY: `true` / hop counts / malformed entries refuse startup.
 *   AC2 — key = request.ip, IPv4-mapped → IPv4, native IPv6 → /64; one startup
 *         warning in production without TRUST_PROXY.
 *   AC3 — (a) forged XFF from an unlisted socket is ignored (one bucket);
 *         (b) behind a listed proxy, two XFF clients get two buckets;
 *         (c) two IPv6 of one /64 share a bucket (negative control: another /64);
 *         (d) two IPv4 clients seen as ::ffff:… get two buckets;
 *         (e) multi-entry XFF: the rightmost non-listed entry is the key, never
 *             the leftmost.
 *
 * Every bucket test makes 20 allowed calls then checks the 21st (A §6.3 limit).
 * The negative controls (mutants that break each rule and make these tests
 * fail) are recorded in tests/evidence/t_61eb3e4a/.
 *
 * AR-4: documentation addresses only — proxies in 203.0.113.0/24, clients in
 * 198.51.100.0/24 and 192.0.2.0/24 (RFC 5737), IPv6 in 2001:db8::/32 (RFC 3849).
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import './test-env';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../../src/server';
import { createTestServer, type TestServer } from '../helpers/test-server';

const LIMIT = 20;
const PROXY_A = '203.0.113.10';
const PROXY_B = '203.0.113.11';
const API_DIR = join(import.meta.dirname, '..', '..');
const SIGNING_ENV = 'JWT_SECRET';

const saved = {
  trust: process.env.TRUST_PROXY,
  nodeEnv: process.env.NODE_ENV,
  key: process.env.PRELOGIN_FAKE_KEY,
  signing: process.env[SIGNING_ENV],
};
/** Synthetic per-call signing value: since t_44832853 production refuses to
 * start without the JWT signing variable. */
const syntheticSigning = () => `synthetic-signing-${randomBytes(16).toString('hex')}`;
function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

let current: TestServer | undefined;
afterEach(async () => {
  await current?.close();
  current = undefined;
  restore('TRUST_PROXY', saved.trust);
  restore('NODE_ENV', saved.nodeEnv);
  restore('PRELOGIN_FAKE_KEY', saved.key);
  restore(SIGNING_ENV, saved.signing);
});

/** Server with TRUST_PROXY set to `trust` (undefined = unset). */
async function serverWith(trust: string | undefined, logLines?: string[]): Promise<TestServer> {
  restore('TRUST_PROXY', trust);
  const logger = logLines
    ? { level: 'warn', stream: { write: (m: string) => void logLines.push(m) } }
    : false;
  current = await createTestServer('pm-t61eb3e4a-', { logger });
  return current;
}

function prelogin(t: TestServer, socket: string, xff?: string) {
  return t.server.inject({
    method: 'POST',
    url: '/auth/prelogin',
    payload: { identifier: 'proxy-client@example.test' },
    remoteAddress: socket,
    headers: xff === undefined ? {} : { 'x-forwarded-for': xff },
  });
}

/** Status codes of `n` calls, each built by `call(i)`, sent one after another. */
async function statuses(n: number, call: (i: number) => ReturnType<typeof prelogin>): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < n; i += 1) out.push((await call(i)).statusCode);
  return out;
}

const all200 = new Array<number>(LIMIT).fill(200);

// ─── AC1 — startup validation ────────────────────────────────────────────────

describe('t_61eb3e4a AC1: TRUST_PROXY is validated at startup', () => {
  it.each([
    ['true', /TRUST_PROXY must not be 'true'/],
    ['1', /TRUST_PROXY must not be a hop count/],
    ['2', /TRUST_PROXY must not be a hop count/],
    ['loopback', /TRUST_PROXY contains an invalid entry/],
    [`${PROXY_A},`, /TRUST_PROXY contains an empty entry/],
    // t_57e1b6ed: catch-all ranges trust everyone, like 'true'.
    ['0.0.0.0/0', /TRUST_PROXY must not contain a catch-all range/],
    ['::/0', /TRUST_PROXY must not contain a catch-all range/],
    [`${PROXY_A},10.0.0.0/0`, /TRUST_PROXY must not contain a catch-all range/],
  ])('TRUST_PROXY=%j → createServer() refuses to start', (value, message) => {
    process.env.TRUST_PROXY = value;
    // A valid key, so production gets past the PRELOGIN_FAKE_KEY check.
    process.env.PRELOGIN_FAKE_KEY = randomBytes(32).toString('base64');
    for (const env of ['production', 'test', 'development']) {
      process.env.NODE_ENV = env;
      expect(() => createServer({ logger: false })).toThrow(message);
    }
  });

  it('an IP/CIDR list is accepted and reaches Fastify trustProxy', async () => {
    const t = await serverWith(`${PROXY_A}, 10.0.0.0/8, 2001:db8:ffff::/48`);
    const res = await t.server.inject({
      method: 'GET',
      url: '/health',
      remoteAddress: PROXY_A,
      headers: { 'x-forwarded-for': '198.51.100.99' },
    });
    expect(res.statusCode).toBe(200);
    // request.ip as Fastify resolves it, observed through a throwaway route.
    const probe = createServer({ logger: false });
    probe.get('/ip', async (req) => ({ ip: req.ip }));
    await probe.ready();
    try {
      const viaProxy = await probe.inject({
        method: 'GET',
        url: '/ip',
        remoteAddress: PROXY_A,
        headers: { 'x-forwarded-for': '198.51.100.99' },
      });
      expect(viaProxy.json()).toEqual({ ip: '198.51.100.99' });
      const direct = await probe.inject({
        method: 'GET',
        url: '/ip',
        remoteAddress: '192.0.2.50',
        headers: { 'x-forwarded-for': '198.51.100.99' },
      });
      expect(direct.json()).toEqual({ ip: '192.0.2.50' });
    } finally {
      await probe.close();
    }
  });
});

// ─── AC2 — production warning ────────────────────────────────────────────────

describe('t_61eb3e4a AC2: one startup warning in production without TRUST_PROXY', () => {
  const WARNING = 'TRUST_PROXY is not set in production';
  // t_44832853: production servers below must get past the JWT startup check.
  beforeEach(() => {
    process.env[SIGNING_ENV] = syntheticSigning();
  });

  it('production, TRUST_PROXY unset: exactly one warning, at startup, not repeated per request', async () => {
    process.env.NODE_ENV = 'production';
    process.env.PRELOGIN_FAKE_KEY = randomBytes(32).toString('base64');
    const lines: string[] = [];
    const t = await serverWith(undefined, lines);
    expect(lines.filter((l) => l.includes(WARNING))).toHaveLength(1);
    for (let i = 0; i < 3; i += 1) expect((await prelogin(t, '192.0.2.60')).statusCode).toBe(200);
    expect(lines.filter((l) => l.includes(WARNING))).toHaveLength(1);
    expect(JSON.parse(lines.find((l) => l.includes(WARNING)) as string).level).toBe(40); // pino warn
  });

  it.each([
    ['production, TRUST_PROXY set', 'production', PROXY_A],
    ['production, TRUST_PROXY empty', 'production', ''],
    ['test, TRUST_PROXY unset', 'test', undefined],
    ['development, TRUST_PROXY unset', 'development', undefined],
  ])('%s: the warning appears only when production has no trusted proxy', async (_label, env, trust) => {
    process.env.NODE_ENV = env;
    process.env.PRELOGIN_FAKE_KEY = randomBytes(32).toString('base64');
    const lines: string[] = [];
    await serverWith(trust, lines);
    const expected = env === 'production' && !trust ? 1 : 0;
    expect(lines.filter((l) => l.includes(WARNING))).toHaveLength(expected);
  });

  // qa r1 D1: src/index.ts calls createServer() with NO logger option. These
  // tests use that default path (no `logger` key at all). Since t_3dde3705 the
  // default logger is ON in production (pino JSON, level warn, on stdout), so
  // the warning is a JSON line there; the console.warn fallback only serves a
  // server whose logger is off. Both outputs are counted: exactly n in total.
  it.each([
    ['production, TRUST_PROXY unset', 1, 'production', undefined],
    ['production, TRUST_PROXY empty', 1, 'production', ''],
    ['production, TRUST_PROXY set', 0, 'production', PROXY_A],
    ['test, TRUST_PROXY unset', 0, 'test', undefined],
  ])('default logger (as src/index.ts): %s → %i warning(s) written, not repeated per request', async (_l, n, env, trust) => {
    process.env.NODE_ENV = env;
    process.env.PRELOGIN_FAKE_KEY = randomBytes(32).toString('base64');
    restore('TRUST_PROXY', trust);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const stdout: string[] = [];
    const origWrite = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdout.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      current = await createTestServer('pm-t61eb3e4a-', {});
      const jsonHits = () => stdout.filter((l) => l.includes(WARNING));
      const hits = () => warn.mock.calls.filter((c) => String(c[0]).includes(WARNING)).length + jsonHits().length;
      expect(hits()).toBe(n);
      for (let i = 0; i < 3; i += 1) expect((await prelogin(current, '192.0.2.61')).statusCode).toBe(200);
      expect(hits()).toBe(n);
      // In production it is the pino line, at warn (t_3dde3705).
      if (env === 'production' && n === 1) expect(JSON.parse(jsonHits()[0]!).level).toBe(40);
    } finally {
      process.stdout.write = origWrite;
      warn.mockRestore();
    }
  });

  /** Boots the real entry point (`tsx src/index.ts`) and returns its whole
   * stdout+stderr once it is listening (then SIGTERM). */
  async function bootEntryPoint(trust: string | undefined): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), 'pm-t61eb3e4a-main-'));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      PORT: '0',
      HOST: '127.0.0.1',
      DATABASE_URL: join(dir, 'main.db'),
      PRELOGIN_FAKE_KEY: randomBytes(32).toString('base64'),
      [SIGNING_ENV]: syntheticSigning(),
    };
    if (trust === undefined) delete env.TRUST_PROXY;
    else env.TRUST_PROXY = trust;
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: API_DIR, env });
    let output = '';
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`entry point did not start:\n${output}`)), 15_000);
        const onData = (d: Buffer) => {
          output += d.toString();
          if (output.includes(' listening at ')) {
            clearTimeout(timer);
            resolve();
          }
        };
        child.stdout.on('data', onData);
        child.stderr.on('data', onData);
        child.on('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`entry point exited (${code}):\n${output}`));
        });
      });
    } finally {
      const exited = new Promise((r) => child.once('close', r));
      child.kill('SIGTERM');
      await exited;
      rmSync(dir, { recursive: true, force: true });
    }
    return output;
  }

  it('real entry point, production, TRUST_PROXY unset: the warning is printed exactly once', async () => {
    const out = await bootEntryPoint(undefined);
    expect(out.split('\n').filter((l) => l.includes(WARNING))).toHaveLength(1);
  }, 20_000);

  it('real entry point, production, TRUST_PROXY set: no warning', async () => {
    const out = await bootEntryPoint(PROXY_A);
    expect(out).toContain(' listening at ');
    expect(out).not.toContain(WARNING);
  }, 20_000);
});

// ─── AC3 — buckets ───────────────────────────────────────────────────────────

describe('t_61eb3e4a AC3 (a): a forged X-Forwarded-For from an unlisted socket is ignored', () => {
  it('TRUST_PROXY unset: 20 calls with 20 different forged XFF, the 21st (another XFF) → 429', async () => {
    const t = await serverWith(undefined);
    const socket = '192.0.2.70';
    expect(await statuses(LIMIT, (i) => prelogin(t, socket, `198.51.100.${i + 1}`))).toEqual(all200);
    expect((await prelogin(t, socket, '198.51.100.200')).statusCode).toBe(429);
    expect((await prelogin(t, socket)).statusCode).toBe(429); // same bucket without the header
  });

  it('TRUST_PROXY set but the socket is not a listed proxy: forged XFF still ignored', async () => {
    const t = await serverWith(PROXY_A);
    const socket = '192.0.2.71';
    expect(await statuses(LIMIT, (i) => prelogin(t, socket, `198.51.100.${i + 1}, ${PROXY_A}`))).toEqual(all200);
    expect((await prelogin(t, socket, '198.51.100.201')).statusCode).toBe(429);
  });
});

describe('t_61eb3e4a AC3 (b): behind a listed proxy, two XFF clients have two buckets', () => {
  it('client A: calls 1..20 → 200, 21st → 429; client B through the same proxy → 200', async () => {
    const t = await serverWith(PROXY_A);
    const clientA = '198.51.100.11';
    const clientB = '198.51.100.12';
    expect(await statuses(LIMIT, () => prelogin(t, PROXY_A, clientA))).toEqual(all200);
    const a21 = await prelogin(t, PROXY_A, clientA);
    expect(a21.statusCode).toBe(429);
    expect(a21.headers['retry-after']).toBeDefined();
    expect((await prelogin(t, PROXY_A, clientB)).statusCode).toBe(200);
    // The proxy's own address is not the bucket: a direct call from it passes.
    expect((await prelogin(t, PROXY_A)).statusCode).toBe(200);
  });
});

describe('t_61eb3e4a AC3 (c): two IPv6 addresses of one /64 share a bucket', () => {
  it('behind a listed proxy: 20 calls from 2001:db8:1:2::1, the 21st from 2001:db8:1:2:ffff::9 → 429', async () => {
    const t = await serverWith(PROXY_A);
    expect(await statuses(LIMIT, () => prelogin(t, PROXY_A, '2001:db8:1:2::1'))).toEqual(all200);
    expect((await prelogin(t, PROXY_A, '2001:db8:1:2:ffff::9')).statusCode).toBe(429);
    // Negative control: the neighbouring /64 is another bucket.
    expect((await prelogin(t, PROXY_A, '2001:db8:1:3::1')).statusCode).toBe(200);
  });

  it('direct IPv6 sockets (no proxy): same /64 shares, another /64 does not', async () => {
    const t = await serverWith(undefined);
    expect(await statuses(LIMIT, (i) => prelogin(t, `2001:db8:2:2::${(i + 1).toString(16)}`))).toEqual(all200);
    expect((await prelogin(t, '2001:db8:2:2:abcd::1')).statusCode).toBe(429);
    expect((await prelogin(t, '2001:db8:2:3::1')).statusCode).toBe(200);
  });
});

describe('t_61eb3e4a AC3 (d): IPv4 clients seen as ::ffff:… keep one bucket each', () => {
  it('20 calls from ::ffff:198.51.100.21, 21st → 429; ::ffff:198.51.100.22 → 200', async () => {
    const t = await serverWith(undefined);
    expect(await statuses(LIMIT, () => prelogin(t, '::ffff:198.51.100.21'))).toEqual(all200);
    expect((await prelogin(t, '::ffff:198.51.100.21')).statusCode).toBe(429);
    expect((await prelogin(t, '::ffff:198.51.100.22')).statusCode).toBe(200);
  });

  it('the mapped and the plain form of one IPv4 address share a bucket', async () => {
    const t = await serverWith(undefined);
    expect(await statuses(LIMIT, () => prelogin(t, '198.51.100.23'))).toEqual(all200);
    expect((await prelogin(t, '::ffff:198.51.100.23')).statusCode).toBe(429);
  });

  it('behind a listed proxy, mapped XFF clients also keep one bucket each', async () => {
    const t = await serverWith(PROXY_A);
    expect(await statuses(LIMIT, () => prelogin(t, PROXY_A, '::ffff:198.51.100.24'))).toEqual(all200);
    expect((await prelogin(t, PROXY_A, '::ffff:198.51.100.24')).statusCode).toBe(429);
    expect((await prelogin(t, PROXY_A, '::ffff:198.51.100.25')).statusCode).toBe(200);
  });
});

describe('t_61eb3e4a AC3 (e): multi-entry XFF — the rightmost non-listed entry is the key', () => {
  it('leftmost entries vary on every call, the rightmost client is fixed → 21st call 429', async () => {
    const t = await serverWith(`${PROXY_A},${PROXY_B}`);
    const client = '198.51.100.31';
    // Chain: forged-left, client, PROXY_B (second proxy) → socket PROXY_A.
    expect(
      await statuses(LIMIT, (i) => prelogin(t, PROXY_A, `192.0.2.${i + 100}, ${client}, ${PROXY_B}`)),
    ).toEqual(all200);
    expect((await prelogin(t, PROXY_A, `192.0.2.250, ${client}, ${PROXY_B}`)).statusCode).toBe(429);
    // Another real client behind the same forged leftmost value → its own bucket.
    expect((await prelogin(t, PROXY_A, `192.0.2.100, 198.51.100.32, ${PROXY_B}`)).statusCode).toBe(200);
  });

  it('a fixed leftmost value never becomes the key: different real clients behind it are not merged', async () => {
    const t = await serverWith(`${PROXY_A},${PROXY_B}`);
    const forged = '192.0.2.99';
    expect(
      await statuses(LIMIT + 1, (i) => prelogin(t, PROXY_A, `${forged}, 198.51.100.${40 + i}, ${PROXY_B}`)),
    ).toEqual(new Array<number>(LIMIT + 1).fill(200));
  });
});
