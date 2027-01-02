/** @fileoverview t_05d122b2 — ADR-008 C §14: AUTO_LOCK_TIMEOUT_MS is validated
 * at startup (criteria 2 and 5).
 *
 *   - unset or empty (after trim) → the 15-minute default, NOT a refusal;
 *   - a decimal integer from 60000 to 3600000 → that value (bounds included);
 *   - any other set value (not an integer, sign, exponent, decimal, hex,
 *     trailing garbage, out of range) → createServer() throws a message that
 *     names the variable and the range, never the value, and the real entry
 *     point exits 1 with "[api] startup refused: AUTO_LOCK_TIMEOUT_MS …"
 *     without ever listening. Before this card an invalid value silently fell
 *     back to 15 min, and parseInt accepted '300000abc' / '1e6'.
 *
 * Test type: config startup (unit + in-process createServer + spawned entry point).
 */

import { describe, it, expect, afterEach } from 'vitest';
import './auth/test-env';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../src/server';
import {
  AUTO_LOCK_TIMEOUT_ENV,
  DEFAULT_AUTO_LOCK_TIMEOUT_MS,
  config,
  parseAutoLockTimeoutMs,
} from '../src/config';
import { createTestServer, type TestServer } from './helpers/test-server';

const API_DIR = join(import.meta.dirname, '..');
const REFUSED = /^AUTO_LOCK_TIMEOUT_MS must be an integer number of milliseconds from 60000 to 3600000/;

const saved = process.env[AUTO_LOCK_TIMEOUT_ENV];
function setDelay(value: string | undefined): void {
  if (value === undefined) delete process.env[AUTO_LOCK_TIMEOUT_ENV];
  else process.env[AUTO_LOCK_TIMEOUT_ENV] = value;
}

let current: TestServer | undefined;
afterEach(async () => {
  await current?.close();
  current = undefined;
  setDelay(saved);
});

const INVALID: Array<[string, string]> = [
  ['non-numeric', 'abc'],
  ['below the minimum', '59999'],
  ['zero', '0'],
  ['above the maximum', '3600001'],
  ['far above (a week)', '604800000'],
  ['decimal', '300000.5'],
  ['decimal with .0', '300000.0'],
  ['exponent', '3e5'],
  ['negative', '-300000'],
  ['explicit plus sign', '+300000'],
  ['hex', '0x493E0'],
  ['trailing garbage (parseInt used to read 300000)', '300000abc'],
  ['unit suffix', '5m'],
  ['two numbers', '300000 600000'],
  ['unsafe integer', '99999999999999999999'],
];

describe('t_05d122b2: parseAutoLockTimeoutMs', () => {
  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['blank', '   '],
  ])('%s → the 15-minute default', (_l, raw) => {
    expect(parseAutoLockTimeoutMs(raw)).toBe(15 * 60 * 1000);
    expect(DEFAULT_AUTO_LOCK_TIMEOUT_MS).toBe(900_000);
  });

  it.each([
    ['the minimum (1 min)', '60000', 60_000],
    ['5 min', '300000', 300_000],
    ['not a whole second', '90500', 90_500],
    ['30 min', '1800000', 1_800_000],
    ['the maximum (60 min)', '3600000', 3_600_000],
    ['surrounding whitespace', ' 300000\n', 300_000],
  ])('%s → accepted', (_l, raw, ms) => {
    expect(parseAutoLockTimeoutMs(raw)).toBe(ms);
  });

  it.each(INVALID)('%s (%s) → throws, naming the variable and the range, never the value', (_l, raw) => {
    let message = '';
    expect(() => {
      try {
        parseAutoLockTimeoutMs(raw);
      } catch (e) {
        message = (e as Error).message;
        throw e;
      }
    }).toThrow(REFUSED);
    expect(message).toContain(AUTO_LOCK_TIMEOUT_ENV);
    // One fixed message for every input: the value is never echoed.
    expect(message).toBe(
      'AUTO_LOCK_TIMEOUT_MS must be an integer number of milliseconds from 60000 to 3600000 (or unset, which means 900000)',
    );
  });
});

describe('t_05d122b2: createServer() reads AUTO_LOCK_TIMEOUT_MS once, at startup', () => {
  it.each(INVALID)('%s (%s) → createServer() throws before any server exists', (_l, raw) => {
    setDelay(raw);
    expect(() => createServer({ logger: false })).toThrow(REFUSED);
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
  ])('%s → starts with the 15-minute default', async (_l, raw) => {
    setDelay(raw);
    current = await createTestServer('pm-t05d-cfg-', { logger: false });
    expect(config.autoLockTimeoutMs).toBe(900_000);
    expect((await current.server.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
  });

  it('a valid value → starts with it', async () => {
    setDelay('300000');
    current = await createTestServer('pm-t05d-cfg-', { logger: false });
    expect(config.autoLockTimeoutMs).toBe(300_000);
  });

  it('a refused value does not change the delay of the running process', async () => {
    setDelay('300000');
    current = await createTestServer('pm-t05d-cfg-', { logger: false });
    setDelay('abc');
    expect(() => createServer({ logger: false })).toThrow(REFUSED);
    expect(config.autoLockTimeoutMs).toBe(300_000);
  });
});

// ─── Real entry point: exit 1 before listen() ────────────────────────────────

interface Run {
  code: number | null;
  output: string;
}

/** Boots `tsx src/index.ts` (development: no production secrets needed, so the
 * AUTO_LOCK_TIMEOUT_MS check is the one that decides). */
async function bootEntryPoint(delay: string | undefined): Promise<Run> {
  const dir = mkdtempSync(join(tmpdir(), 'pm-t05d-main-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'development',
    PORT: '0',
    HOST: '127.0.0.1',
    DATABASE_URL: join(dir, 'main.db'),
  };
  delete env.TRUST_PROXY;
  delete env.REGISTRATION_ENABLED;
  if (delay === undefined) delete env[AUTO_LOCK_TIMEOUT_ENV];
  else env[AUTO_LOCK_TIMEOUT_ENV] = delay;
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: API_DIR, env });
  let output = '';
  const closed = new Promise<number | null>((r) => child.once('close', (code) => r(code)));
  try {
    return await new Promise<Run>((resolve, reject) => {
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
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    await closed;
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('t_05d122b2: the real entry point', () => {
  it.each([
    ['non-numeric', 'abc'],
    ['out of range', '3600001'],
  ])('AUTO_LOCK_TIMEOUT_MS %s → exit 1, "[api] startup refused: AUTO_LOCK_TIMEOUT_MS …", never listening', async (_l, raw) => {
    const run = await bootEntryPoint(raw);
    expect(run.code).toBe(1);
    expect(run.output).toContain(
      '[api] startup refused: AUTO_LOCK_TIMEOUT_MS must be an integer number of milliseconds from 60000 to 3600000',
    );
    expect(run.output).not.toContain(' listening at ');
  }, 20_000);

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['valid', '1800000'],
  ])('AUTO_LOCK_TIMEOUT_MS %s → listening', async (_l, raw) => {
    const run = await bootEntryPoint(raw);
    expect(run.output).toContain(' listening at ');
    expect(run.output).not.toContain('startup refused');
  }, 20_000);
});
