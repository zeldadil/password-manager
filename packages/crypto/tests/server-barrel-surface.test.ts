/** @fileoverview Server barrel surface guard (t_5702439c, ADR-008 C §8, AR-6).
 *
 * Test type: unit (static + import-time, no derivation).
 *
 * The server entry `@password-manager/crypto` (src/index.ts) used to export a
 * legacy server-side key derivation (`deriveVaultKey`, `registerMasterPassword`,
 * `unlockVaultKey`), vault-data helpers (`vault.ts`) and a second, untested JWT
 * module (`jwt.ts`, signature compared with `!==`). None had a production
 * caller, and ADR-008 C §8 forbids server derivation. They were removed; this
 * file fails if any of them comes back:
 *   1. the runtime export list of src/index.ts is exactly the reviewed one;
 *   2. none of the removed names is exported (explicit, readable failure);
 *   3. src/jwt.ts and src/vault.ts do not exist, and src/ holds only the
 *      reviewed modules;
 *   4. no src/ file references the native `argon2` binding in any loading form
 *      (static/dynamic import, require, createRequire(…)(…): any quoted
 *      specifier, see tests/helpers/module-specifier-scan.ts, t_03dc27f5) or
 *      defines/calls a removed function (comments may still name them);
 *   5. package.json exposes no new entry point that could re-open them;
 *   6. the native `argon2` binding is a devDependency only (t_cc710d48).
 *
 * AR-4: no secret, key or password appears here.
 */

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import * as serverBarrel from '../src/index';
import { forbiddenModuleRefs } from './helpers/module-specifier-scan';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, '..');
const srcDir = path.join(pkgRoot, 'src');

/** Every name the removed code exported from the server barrel. */
const REMOVED_EXPORTS = [
  // legacy server derivation (src/index.ts)
  'deriveVaultKey',
  'registerMasterPassword',
  'unlockVaultKey',
  // src/vault.ts
  'encryptVaultData',
  'decryptVaultData',
  // src/jwt.ts
  'ACCESS_TOKEN_TTL_MS',
  'REFRESH_TOKEN_TTL_MS',
  'signJwt',
  'verifyJwt',
  'decodeJwt',
  'signAccessToken',
  'signRefreshToken',
] as const;

/** Strip block and line comments, keep code only. */
function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

describe('t_5702439c: server barrel exports only the reviewed surface', () => {
  it('runtime export list of src/index.ts is exactly KDF params + AEAD', () => {
    expect(Object.keys(serverBarrel).sort()).toEqual([
      'ARGON2_BROWSER_VERSION',
      'ARGON2_VERSION',
      'KDF_PARAMS',
      'decrypt',
      'encrypt',
    ]);
  });

  it.each(REMOVED_EXPORTS)('%s is not exported by the server barrel', (name) => {
    expect(Object.keys(serverBarrel)).not.toContain(name);
  });

  it('src/jwt.ts and src/vault.ts are gone; src/ holds only the reviewed modules', () => {
    expect(existsSync(path.join(srcDir, 'jwt.ts'))).toBe(false);
    expect(existsSync(path.join(srcDir, 'vault.ts'))).toBe(false);
    expect(readdirSync(srcDir).sort()).toEqual([
      'aead.ts',
      'argon2-browser-ambient.ts',
      'client-derivation.ts',
      'index.ts',
      'kdf-params.ts',
      'resource-secret.ts',
    ]);
  });

  it('no src/ file imports the native argon2 binding or references a removed function', () => {
    const files = readdirSync(srcDir).filter((f) => f.endsWith('.ts'));
    expect(files).toContain('index.ts');
    const offenders: string[] = [];
    const removed = new RegExp(`\\b(${REMOVED_EXPORTS.join('|')})\\b`);
    for (const f of files) {
      const code = codeOnly(readFileSync(path.join(srcDir, f), 'utf8'));
      // Any quoted `argon2` specifier in code: static/dynamic import, require,
      // createRequire(…)(…), a const holding the name… (t_03dc27f5, qa Q2).
      for (const spec of forbiddenModuleRefs(code, ['argon2'])) offenders.push(`${f}: native argon2 reference '${spec}'`);
      if (removed.test(code)) offenders.push(`${f}: ${code.match(removed)![1]}`);
    }
    expect(offenders).toEqual([]);
  });

  it('package.json entry points are unchanged (no subpath re-opens the removed modules)', () => {
    const pkg = JSON.parse(readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
    expect(pkg.exports).toEqual({
      '.': './src/index.ts',
      './client': './src/client-derivation.ts',
      './kdf-params': './src/kdf-params.ts',
      './package.json': './package.json',
    });
    expect(pkg.main).toBe('src/index.ts');
  });

  // t_cc710d48: since t_5702439c nothing in src/ loads the native binding; its
  // only user is tests/helpers/native-argon2id-reference.ts (the conformance
  // reference). A production install (`pnpm install --prod`, the API image)
  // must therefore neither fetch nor compile it.
  it('native argon2 is a devDependency only (never installed in production)', () => {
    const pkg = JSON.parse(readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      expect(pkg[field] ?? {}, field).not.toHaveProperty('argon2');
    }
    expect(pkg.devDependencies).toHaveProperty('argon2');
    // The browser KDF stays a production dependency (client-derivation.ts).
    expect(pkg.dependencies).toHaveProperty('argon2-browser');
  });
});
