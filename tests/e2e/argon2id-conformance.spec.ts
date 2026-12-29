import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import {
  KDF_PARAMS,
  ARGON2_VERSION,
  ARGON2_BROWSER_VERSION,
} from '../../packages/crypto/src/kdf-params';
import {
  RFC9106_ARGON2ID_VECTOR,
  SEC001_VECTORS,
  toHex,
} from '../../packages/crypto/tests/vectors/argon2id-vectors';

/**
 * Permanent Argon2id conformance check for `argon2-browser` (t_d31b31ee, ADR-009).
 *
 * Runs in every configured project (chromium, firefox, webkit). For each shipped
 * build of the pinned library it derives:
 *   - the RFC 9106 §5.3 Argon2id vector (secret + associated data), and
 *   - the SEC-001 vectors with the exact KDF_PARAMS, whose expected tags are frozen
 *     from the server binding (the unit test packages/crypto/tests/
 *     argon2id-conformance.test.ts re-proves them against `argon2` on every run),
 * and requires byte-for-byte equality. Any mismatch fails the `e2e` CI job.
 *
 * Correctness only — nothing here measures or asserts time.
 *
 * Parameters come from packages/crypto/src/kdf-params.ts; they are never re-typed.
 * AR-4: public RFC vector + synthetic inputs only, no network I/O (the page origin
 * is a reserved `.test` host served from disk by page.route).
 */

const ORIGIN = 'http://argon2-conformance.test';

// Resolve the library through packages/crypto, which owns the pinned dependency.
const cryptoRequire = createRequire(path.resolve(__dirname, '../../packages/crypto/package.json'));
const pkgDir = path.dirname(cryptoRequire.resolve('argon2-browser/package.json'));
const installedVersion: string = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version;

const FILES: Record<string, { file: string; type: string }> = {
  '/lib/argon2.js': { file: 'lib/argon2.js', type: 'text/javascript' },
  '/dist/argon2.js': { file: 'dist/argon2.js', type: 'text/javascript' },
  '/dist/argon2.wasm': { file: 'dist/argon2.wasm', type: 'application/wasm' },
  '/dist/argon2-bundled.min.js': { file: 'dist/argon2-bundled.min.js', type: 'text/javascript' },
};

// The two ways the package can be consumed in a browser:
//  - "lib":     package entry point (lib/argon2.js) loading dist/argon2.js + dist/argon2.wasm
//  - "bundled": dist/argon2-bundled.min.js, WASM inlined
// dist/argon2-simd.wasm is not loaded by either default path; using it requires
// adding it here first (ADR-009 §4).
const BUILDS = {
  lib: `<script>window.argon2WasmPath = '/dist/argon2.wasm';</script><script src="/lib/argon2.js"></script>`,
  bundled: `<script src="/dist/argon2-bundled.min.js"></script>`,
} as const;
type Build = keyof typeof BUILDS;

async function openBuild(page: Page, build: Build): Promise<void> {
  await page.route(`${ORIGIN}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/') {
      return route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><html><head><meta charset="utf-8">${BUILDS[build]}</head><body>argon2id-conformance</body></html>`,
      });
    }
    const entry = FILES[pathname];
    if (!entry) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({ status: 200, contentType: entry.type, body: readFileSync(path.join(pkgDir, entry.file)) });
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => typeof (window as any).argon2?.hash === 'function');
}

interface HashInput {
  type: 'argon2id' | 'argon2d';
  password: number[];
  salt: number[];
  secret?: number[];
  ad?: number[];
  memoryKiB: number;
  passes: number;
  parallelism: number;
  tagLength: number;
}

/** Run argon2-browser in the page; returns the tag bytes. */
async function browserHash(page: Page, input: HashInput): Promise<Uint8Array> {
  const out = await page.evaluate(async (p) => {
    const a = (window as any).argon2;
    const type = p.type === 'argon2id' ? a.ArgonType.Argon2id : a.ArgonType.Argon2d;
    const r = await a.hash({
      pass: new Uint8Array(p.password),
      salt: new Uint8Array(p.salt),
      secret: p.secret ? new Uint8Array(p.secret) : undefined,
      ad: p.ad ? new Uint8Array(p.ad) : undefined,
      time: p.passes,
      mem: p.memoryKiB,
      parallelism: p.parallelism,
      hashLen: p.tagLength,
      type,
    });
    return Array.from(r.hash as Uint8Array, (b) => b & 0xff);
  }, input);
  return Uint8Array.from(out);
}

/** SEC-001 inputs built from the shared constants only. */
function sec001Input(password: Uint8Array, salt: Uint8Array): HashInput {
  // argon2-browser only exposes Argon2id/Argon2d/Argon2i via its enum; SEC-001
  // mandates argon2id, so refuse to run if the shared constant ever says otherwise.
  if (KDF_PARAMS.algorithm !== 'argon2id') throw new Error(`unexpected KDF algorithm ${KDF_PARAMS.algorithm}`);
  return {
    type: 'argon2id',
    password: [...password],
    salt: [...salt],
    memoryKiB: KDF_PARAMS.memory,
    passes: KDF_PARAMS.iterations,
    parallelism: KDF_PARAMS.parallelism,
    tagLength: KDF_PARAMS.hashLength,
  };
}

test.describe('argon2-browser conformance (ADR-009)', () => {
  test('the pinned library version is the one under test', () => {
    expect(installedVersion).toBe(ARGON2_BROWSER_VERSION);
    // argon2-browser hard-codes Argon2 v1.3; the RFC vector below proves it.
    expect(ARGON2_VERSION).toBe(RFC9106_ARGON2ID_VECTOR.version);
  });

  for (const build of Object.keys(BUILDS) as Build[]) {
    test.describe(`${build} build`, () => {
      test(`RFC 9106 §5.3 Argon2id vector (secret + associated data)`, async ({ page, browserName }, testInfo) => {
        testInfo.annotations.push({ type: 'engine', description: `${browserName} ${page.context().browser()?.version()}` });
        await openBuild(page, build);
        const v = RFC9106_ARGON2ID_VECTOR;
        const tag = await browserHash(page, {
          type: 'argon2id',
          password: [...v.password],
          salt: [...v.salt],
          secret: [...v.secret],
          ad: [...v.associatedData],
          memoryKiB: v.memoryKiB,
          passes: v.passes,
          parallelism: v.parallelism,
          tagLength: v.tagLength,
        });
        expect(toHex(tag)).toBe(toHex(v.tag));
      });

      for (const v of SEC001_VECTORS) {
        test(`SEC-001 KDF_PARAMS vector "${v.name}" equals the server binding`, async ({ page, browserName }, testInfo) => {
          testInfo.annotations.push({ type: 'engine', description: `${browserName} ${page.context().browser()?.version()}` });
          await openBuild(page, build);
          const tag = await browserHash(page, sec001Input(v.password, v.salt));
          expect(tag.length).toBe(KDF_PARAMS.hashLength);
          expect(toHex(tag)).toBe(toHex(v.tag));
        });
      }

      // Negative control: proves the comparison above is not vacuous — the same
      // harness with the wrong Argon2 variant (the exact harness bug found in
      // t_b37ce45a #384) must NOT reproduce the expected tag.
      test('negative control: Argon2d with SEC-001 inputs does not match', async ({ page }) => {
        await openBuild(page, build);
        const v = SEC001_VECTORS[0];
        const tag = await browserHash(page, { ...sec001Input(v.password, v.salt), type: 'argon2d' });
        expect(tag.length).toBe(KDF_PARAMS.hashLength);
        expect(toHex(tag)).not.toBe(toHex(v.tag));
      });
    });
  }
});
