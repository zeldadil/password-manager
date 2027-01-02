/** @fileoverview Unit side of the permanent Argon2id conformance check (t_d31b31ee).
 *
 * Test type: unit. The browser side lives in tests/e2e/argon2id-conformance.spec.ts
 * (Playwright, Chromium + Firefox + WebKit).
 *
 * What this file proves:
 *   1. The SEC-001 parameters live in ONE module (`src/kdf-params.ts`) that has no
 *      runtime imports, so the Playwright spec can load the very same object
 *      instead of re-typing numbers; `src/index.ts` re-exports that object.
 *   2. The browser library is pinned to an exact version (no range) and the lockfile
 *      carries its integrity hash.
 *   3. Every frozen vector the browser check compares against is the real output of
 *      the server binding (`argon2` npm package): the RFC 9106 §5.3 vector with
 *      secret + associated data, and the SEC-001 vectors through `nativeArgon2idRaw` (tests/helpers).
 *      If a vector is edited by hand, or the server binding drifts, this goes red.
 *
 * AR-3: positive + negative tests. AR-4: synthetic inputs and the public RFC vector
 * only — no real password, key or credential appears here.
 */

import { describe, it, expect } from 'vitest';
import argon2 from 'argon2';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { KDF_PARAMS as KDF_PARAMS_FROM_INDEX } from '../src/index';
import { nativeArgon2idRaw } from './helpers/native-argon2id-reference';
import { KDF_PARAMS, ARGON2_VERSION, ARGON2_BROWSER_VERSION } from '../src/kdf-params';
import {
  RFC9106_ARGON2ID_VECTOR,
  SEC001_VECTORS,
  hexBytes,
  toHex,
} from './vectors/argon2id-vectors';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, '..');
const repoRoot = path.resolve(pkgRoot, '../..');

// ─── 1. One shared source for the SEC-001 parameters ───────────────────────

describe('SEC-001 KDF parameters — single shared source', () => {
  it('index.ts re-exports the same object as kdf-params.ts (no second copy)', () => {
    expect(KDF_PARAMS_FROM_INDEX).toBe(KDF_PARAMS);
  });

  it('carries exactly the SEC-001 Decision 1 values', () => {
    expect(KDF_PARAMS).toEqual({
      algorithm: 'argon2id',
      memory: 65536,
      iterations: 3,
      parallelism: 4,
      hashLength: 32,
    });
  });

  it('pins Argon2 version 1.3 (0x13)', () => {
    expect(ARGON2_VERSION).toBe(0x13);
  });

  it('kdf-params.ts has no imports, so a browser test can load it as-is', () => {
    const src = readFileSync(path.join(pkgRoot, 'src/kdf-params.ts'), 'utf8');
    expect(src).not.toMatch(/^\s*import\s/m);
    expect(src).not.toMatch(/\brequire\(/);
  });

  it('the Playwright conformance spec reads the parameters, it never re-types them', () => {
    const spec = readFileSync(path.join(repoRoot, 'tests/e2e/argon2id-conformance.spec.ts'), 'utf8');
    expect(spec).toMatch(/from '\.\.\/\.\.\/packages\/crypto\/src\/kdf-params'/);
    // The SEC-001 memory cost must never appear as a literal in the spec.
    expect(spec).not.toMatch(/\b65536\b/);
  });
});

// ─── 2. Exact pin + locked integrity ───────────────────────────────────────

describe('argon2-browser — exact pin', () => {
  const pkg = JSON.parse(readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));

  it('package.json pins an exact version (no ^, ~, range or tag)', () => {
    expect(pkg.dependencies['argon2-browser']).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('the pinned version is the one named in kdf-params.ts', () => {
    expect(pkg.dependencies['argon2-browser']).toBe(ARGON2_BROWSER_VERSION);
  });

  it('the installed package is that exact version', () => {
    const installed = JSON.parse(
      readFileSync(path.join(pkgRoot, 'node_modules/argon2-browser/package.json'), 'utf8'),
    );
    expect(installed.version).toBe(ARGON2_BROWSER_VERSION);
  });

  it('pnpm-lock.yaml locks the version with a sha512 integrity hash', () => {
    const lock = readFileSync(path.join(repoRoot, 'pnpm-lock.yaml'), 'utf8');
    const entry = new RegExp(
      `\\n  argon2-browser@${ARGON2_BROWSER_VERSION.replace(/\./g, '\\.')}:\\n    resolution: \\{integrity: sha512-[A-Za-z0-9+/]+=*\\}`,
    );
    expect(lock).toMatch(entry);
  });
});

// ─── 3. Frozen vectors really are the server binding's output ──────────────

describe('frozen vectors match the server binding (argon2 npm package)', () => {
  it('hexBytes parses the RFC 9106 spaced-byte format and rejects garbage', () => {
    expect(toHex(hexBytes('0d 64 0d f5'))).toBe('0d640df5');
    expect(() => hexBytes('0d 6')).toThrow();
    expect(() => hexBytes('zz')).toThrow();
  });

  it('RFC 9106 §5.3 Argon2id vector (secret + associated data) — server binding passes', async () => {
    const v = RFC9106_ARGON2ID_VECTOR;
    const tag = await argon2.hash(Buffer.from(v.password), {
      type: argon2.argon2id,
      version: v.version,
      memoryCost: v.memoryKiB,
      timeCost: v.passes,
      parallelism: v.parallelism,
      hashLength: v.tagLength,
      salt: Buffer.from(v.salt),
      secret: Buffer.from(v.secret),
      associatedData: Buffer.from(v.associatedData),
      raw: true,
    });
    expect(toHex(tag)).toBe(toHex(v.tag));
  });

  it('RFC 9106 vector inputs are the published fill bytes', () => {
    const v = RFC9106_ARGON2ID_VECTOR;
    expect([...v.password]).toEqual(new Array(32).fill(0x01));
    expect([...v.salt]).toEqual(new Array(16).fill(0x02));
    expect([...v.secret]).toEqual(new Array(8).fill(0x03));
    expect([...v.associatedData]).toEqual(new Array(12).fill(0x04));
    expect([v.memoryKiB, v.passes, v.parallelism, v.tagLength, v.version]).toEqual([32, 3, 4, 32, 0x13]);
  });

  it('negative: dropping the associated data changes the RFC tag', async () => {
    const v = RFC9106_ARGON2ID_VECTOR;
    const tag = await argon2.hash(Buffer.from(v.password), {
      type: argon2.argon2id,
      version: v.version,
      memoryCost: v.memoryKiB,
      timeCost: v.passes,
      parallelism: v.parallelism,
      hashLength: v.tagLength,
      salt: Buffer.from(v.salt),
      secret: Buffer.from(v.secret),
      raw: true,
    });
    expect(toHex(tag)).not.toBe(toHex(v.tag));
  });

  it('there are SEC-001 vectors, all with 16-byte salts and 32-byte tags', () => {
    expect(SEC001_VECTORS.length).toBeGreaterThanOrEqual(2);
    for (const v of SEC001_VECTORS) {
      expect(v.salt.length).toBe(16);
      expect(v.tag.length).toBe(KDF_PARAMS.hashLength);
    }
  });

  for (const v of SEC001_VECTORS) {
    it(`SEC-001 vector "${v.name}" — native argon2 binding (nativeArgon2idRaw) gives the frozen tag`, async () => {
      const out = await nativeArgon2idRaw(Buffer.from(v.password), Buffer.from(v.salt));
      expect(toHex(out)).toBe(toHex(v.tag));
    });
  }

  it('negative: one flipped salt bit gives a different SEC-001 output', async () => {
    const v = SEC001_VECTORS[0];
    const salt = Buffer.from(v.salt);
    salt[0] ^= 0x01;
    const out = await nativeArgon2idRaw(Buffer.from(v.password), salt);
    expect(toHex(out)).not.toBe(toHex(v.tag));
  });
});
