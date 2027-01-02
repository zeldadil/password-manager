/** @fileoverview Self-test of the static module-reference scan (t_03dc27f5).
 *
 * Test type: unit (pure, no I/O, no derivation).
 *
 * `tests/server-barrel-surface.test.ts` forbids the native `argon2` binding in
 * src/ through `forbiddenModuleRefs`. qa mutant Q2 (t_5702439c) showed that the
 * old regex missed `createRequire(import.meta.url)('argon2')`. This file pins every
 * loading form the scan must catch, and the legitimate code it must let through
 * (the client entry imports `argon2-browser`; comments may name `argon2`).
 * Since t_7ae3fc03 it also pins the literal-aware comment stripping: a `//` or
 * `/*` inside a string, template or regex literal (qa probes B1, B2, B3 on
 * t_03dc27f5) must not hide the code after it, and real comments after such a
 * literal must still be dropped.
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
  // qa probes on t_03dc27f5 (t_7ae3fc03): a comment opener inside a literal must
  // not hide the code after it.
  [
    'B1 — `//` inside a string, same line',
    `const qaSep = 'a//b'; export async function qaK() { return import('argon2'); } void qaSep;`,
  ],
  [
    'B2 — `/*` of a glob string, real block comment two lines later',
    [
      `export const qaGlob = 'src/*';`,
      `export async function qaK() { return import('argon2'); }`,
      `/** end of qa probe */`,
    ].join('\n'),
  ],
  [
    'B3 — regex literal `/\\//g`, same line (shape of api src/auth/jwt.ts:33)',
    [
      `import { createRequire as qaCr } from 'node:module';`,
      `export const qaK = (s: string) => [s.replace(/\\//g, '_'), qaCr(import.meta.url)('argon2')];`,
    ].join('\n'),
  ],
  ['`//` inside a double-quoted string', `const u = "x//y"; require('argon2');`],
  ['`/*` inside a template literal', 'const g = `src/*`; require(\'argon2\');\nconst z = 1; /* later */'],
  ['`//` inside a template substitution string', 'const t = `a${\'//\'}b`; require(\'argon2\');'],
  ['nested template in a substitution', 'const t = `a${`//${1}`}b`; require(\'argon2\');'],
  ['object literal inside a substitution', 'const t = `a${ { k: \'//\' }.k }b`; require(\'argon2\');'],
  ['`/` in a regex character class', `const r = /[/]/; require('argon2');`],
  ['`//` in a regex character class', `const r = /[///]/; require('argon2');`],
  ['escaped quote, then `//`, in one string', `const s = 'a\\' //'; require('argon2');`],
  ['`//` in a template body after a substitution', 'const t = `a${b}//c`; require(\'argon2\');'],
  ['`/*` inside a regex', `const r = /a\\/*x/; require('argon2');\n/* end */`],
  ['regex after return', `function f(s: string) { return /\\/\\//.test(s) || require('argon2'); }`],
  ['regex after return, `//` in a class', `function f(s: string) { return /[//]/.test(s) || require('argon2'); }`],
  ['regex after `}` (new statement)', `if (x) {}\n/\\/\\//.test(s); require('argon2');`],
  ['regex after `}`, `//` in a class', `if (x) {}\n/[//]/.test(s); require('argon2');`],
  ['regex after typeof', `const k = typeof /[//]/; require('argon2');`],
  ['regex after `=`, with flags', `const r = /\\/\\//gu; require('argon2');`],
  ['division then a string holding `//`', `const h = a / 2; const s = '//'; require('argon2');`],
  ['escaped backslash ends a string before `//`', `const s = '\\\\'; const u = 'p//q'; require('argon2');`],
  ['unterminated block comment keeps the rest', `/* not closed\nrequire('argon2');`],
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
  // Real comments after a literal that holds a comment opener are still comments.
  ['line comment after a string holding `//`', `const u = 'a//b'; // the native 'argon2' binding`],
  ['block comment after a glob string', `const g = 'src/*'; /* never 'argon2' here */ const h = 1;`],
  ['line comment after a regex holding `//`', `const r = /\\/\\//g; // 'argon2'`],
  ['line comment after a division', `const h = a / b; // 'argon2'`],
  ['line comment after `)` and a division', `const h = (a) / (b); // 'argon2'`],
  ['line comment after `]` and a division', `const h = a[0] / 2; // 'argon2'`],
  ['line comment after a postfix increment and a division', `x++ / 2; // 'argon2'`],
  ['line comment after a property named like a keyword', `const h = o.return / 2; // 'argon2'`],
  ['block comment after a template literal', 'const t = `a/*${b}*/c`; /* \'argon2\' */'],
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
    expect(codeOnly(`/* 'argon2' */ b();`)).toBe('  b();');
    expect(codeOnly(`a(); // x\nb();`)).toBe('a(); \nb();');
    expect(codeOnly(`a/**/b`)).toBe('a b');
  });

  it('codeOnly keeps string, template and regex literals verbatim (t_7ae3fc03)', () => {
    for (const code of [
      `const s = 'a//b'; f();`,
      `const s = "src/*"; f(); const t = '*/';`,
      'const t = `x//y${"/*"}z`; f();',
      `const r = s.replace(/\\//g, '_'); f();`,
      `const r = /[/*]/; f();`,
      `const q = a / b / c; f();`,
    ]) {
      expect(codeOnly(code)).toBe(code);
    }
  });

  it('codeOnly is idempotent (server-barrel-surface strips, then forbiddenModuleRefs strips again)', () => {
    for (const [, code] of [...CAUGHT, ...ALLOWED]) expect(codeOnly(codeOnly(code))).toBe(codeOnly(code));
  });
});
