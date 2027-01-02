/** @fileoverview Self-test of the static module-reference scan (t_03dc27f5).
 *
 * Test type: unit (pure, no I/O, no derivation).
 *
 * `tests/server-barrel-surface.test.ts` forbids the native `argon2` binding in
 * src/ through `forbiddenModuleRefs`. qa mutant Q2 (t_5702439c) showed that the
 * old regex missed `createRequire(import.meta.url)('argon2')`. This file pins every
 * loading form the scan must catch, and the legitimate code it must let through
 * (the client entry imports `argon2-browser`; comments may name `argon2`).
 *
 * AR-4: no secret, key or password appears here.
 */

import { describe, it, expect } from 'vitest';

import { codeOnly, forbiddenModuleRefs, namesPackage, quotedTokens } from './helpers/module-specifier-scan';

/** Same rule as server-barrel-surface.test.ts: native binding only. */
const NATIVE = ['argon2'] as const;

/** Each snippet loads the native binding in a different way; all must be caught. */
const CAUGHT: ReadonlyArray<readonly [string, string]> = [
  ['static default import', `import argon2 from 'argon2';`],
  ['static named import', `import { hash } from "argon2";`],
  ['namespace import', `import * as a from 'argon2';`],
  ['side-effect import', `import 'argon2';`],
  ['type-only import', `import type { Options } from 'argon2';`],
  ['re-export', `export { hash } from 'argon2';`],
  ['export star', `export * from 'argon2';`],
  ['dynamic import', `const m = await import('argon2');`],
  ['dynamic import, spaced', `const m = await import ( 'argon2' );`],
  ['dynamic import, template literal', 'const m = await import(`argon2`);'],
  ['require', `const a = require('argon2');`],
  ['require.resolve', `const p = require.resolve('argon2');`],
  ['module.require', `const a = module.require('argon2');`],
  // qa mutant Q2 (t_5702439c), verbatim
  [
    'createRequire(import.meta.url)(…) — qa Q2',
    [
      `import { createRequire } from 'node:module';`,
      `const nativeKdf = createRequire(import.meta.url)('argon2');`,
      `async function serverKdf(p: Buffer, s: Buffer) { return nativeKdf.hash(p, { type: 2, salt: s, raw: true }); }`,
      `void serverKdf;`,
    ].join('\n'),
  ],
  ['createRequire bound to a const', `const req = createRequire(import.meta.url);\nconst a = req("argon2");`],
  ['specifier held in a const', `const name = 'argon2';\nconst a = await import(name);`],
  ['subpath', `const a = require('argon2/argon2.js');`],
  ['path through node_modules', `const a = require('../../node_modules/argon2');`],
  ['after a stray apostrophe in a regex', `const q = /'/; const a = require('argon2');`],
  ['after a code line ending in a comment', `const x = 1; // note\nconst a = require('argon2');`],
  ['escaped quote in another literal first', `const s = 'it\\'s'; const a = require('argon2');`],
];

/** Legitimate code the scan must NOT flag. */
const ALLOWED: ReadonlyArray<readonly [string, string]> = [
  ['argon2-browser (client entry)', `import argon2 from 'argon2-browser';`],
  ['ambient module declaration for argon2-browser', `declare module 'argon2-browser' {}`],
  ['algorithm name', `const p = { algorithm: 'argon2id' };`],
  ['line comment naming the binding', `// Never import the native 'argon2' binding here.`],
  ['block comment naming the binding', `/** Both the server binding (\`argon2\` npm package) */`],
  ['a different package whose name contains argon2', `import x from 'node-argon2-wrapper';`],
  ['identifier named argon2', `const argon2 = 1; void argon2;`],
  ['url literal survives comment stripping', `const u = 'https://example.test/argon2-notes';`],
];

describe('t_03dc27f5: module-reference scan (crypto rule: native argon2)', () => {
  it.each(CAUGHT)('catches %s', (_label, code) => {
    expect(forbiddenModuleRefs(code, NATIVE).length).toBeGreaterThan(0);
  });

  it.each(ALLOWED)('does not flag %s', (_label, code) => {
    expect(forbiddenModuleRefs(code, NATIVE)).toEqual([]);
  });

  it('quotedTokens finds overlapping tokens and unescapes', () => {
    expect(quotedTokens(`'a'b'`)).toEqual(['a', 'b']);
    expect(quotedTokens('x("y") + `z`')).toEqual(['y', 'z']);
    expect(quotedTokens(`'has space'`)).toEqual([]);
    expect(quotedTokens(`'it\\'s'`)).toContain("it's");
  });

  it('namesPackage: bare name, subpath, node_modules path; not a prefix or suffix', () => {
    expect(namesPackage('argon2', 'argon2')).toBe(true);
    expect(namesPackage('argon2/lib/x', 'argon2')).toBe(true);
    expect(namesPackage('../node_modules/argon2', 'argon2')).toBe(true);
    expect(namesPackage('..\\node_modules\\argon2\\x', 'argon2')).toBe(true);
    expect(namesPackage('argon2-browser', 'argon2')).toBe(false);
    expect(namesPackage('argon2id', 'argon2')).toBe(false);
    expect(namesPackage('my-argon2', 'argon2')).toBe(false);
    expect(namesPackage('@password-manager/crypto/client', '@password-manager/crypto/client')).toBe(true);
    expect(namesPackage('@password-manager/crypto', '@password-manager/crypto/client')).toBe(false);
  });

  it('codeOnly drops comments but keeps code on the same line', () => {
    expect(codeOnly(`a(); // 'argon2'`)).toBe('a(); ');
    expect(codeOnly(`/* 'argon2' */ b();`)).toBe(' b();');
  });
});
