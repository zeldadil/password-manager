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

/** qa round 1 on PR #315 (t_7ae3fc03): shapes where a regex/division misread put
 * the lexer out of step, so that a later `//` or `/*` inside a real string hid
 * the import. Each vector is built so that a misread produces a real comment
 * opener; a misread that only moves text into a literal hides nothing. */
const OUT_OF_STEP: ReadonlyArray<readonly [string, string]> = [
  // --- qa probes, verbatim (REPORT.txt §3)
  ['P1 — non-null `!` then a division', `const h = total! / 2; const p = 'a/b'; const u = 'https://x.test'; import('argon2');`],
  [
    'P1b — non-null `!`, then a glob string, import on the next line',
    `const h = total! / 2; const p = 'a/b'; const g = 'src/*';\nexport async function k() { return import('argon2'); }\nconst z = 1; /* end */\n`,
  ],
  [
    'P3b — `]` then non-null `!` then a division',
    `const n = { a: 1 }.a; const y = [n][0]! / 2; const p = 'a/b'; const u = 'http://x'; import('argon2');`,
  ],
  [
    'P2 — a variable named `of`, then a division',
    `const of = 4; const y = of / 2; const p = 'a/b'; const u = 'https://x.test'; import('argon2');`,
  ],
  ['P4 — CRLF line continuation inside a string', "const s = 'a\\\r\n// '; import('argon2');\r\n"],
  ['P4 — LF line continuation inside a string (control)', "const s = 'a\\\n// '; import('argon2');\n"],
  ['D — regex right after `if (…)` (was a known limit)', `if (x) /\\//.test(s); import('argon2');`],
  ['P5 — `export default` regex, `//` in a class', `export default /[//]/; import('argon2');`],
  // --- non-null `!` and prefix `!`
  ['`)` then non-null `!` then a division', `const h = f(x)! / 2; const u = 'https://x.test'; import('argon2');`],
  ['prefix `!` then a regex', `const k = !/[//]/.test(s); require('argon2');`],
  ['prefix `!` after `if (…)` then a regex', `if (a) !/[//]/.test(s) && require('argon2');`],
  ['`!` after a line break starts a statement', `const a = b\n!/[//]/.test(s) && require('argon2');`],
  ['`!` after a block comment that spans lines', `const a = b /*\n*/ !/[//]/.test(s) && require('argon2');`],
  // --- `)` of a control head
  ['regex after `while (…)` with a nested call', `while (f(x)) /[//]/.test(s) && require('argon2');`],
  ['regex after `for (;;)`', `for (;;) /[//]/.test(s) && require('argon2');`],
  ['regex after `for await (…)`', `for await (const x of y) /[//]/.test(x) && require('argon2');`],
  // --- `of` in a `for` head
  ['regex after `for (const m of`', `for (const m of /[//]/.exec(s) ?? []) require('argon2');`],
  ['regex after `for (const [a] of`', `for (const [a] of /[//]/.exec(s) ?? []) require('argon2');`],
  ['regex after `for (const { a } of`', `for (const { a } of /[//]/.exec(s) ?? []) require('argon2');`],
  [
    'a variable named `of` after a name, outside a `for` head (ASI)',
    `const a = b\nof / 2; const p = 'a/b'; const u = 'https://x.test'; require('argon2');`,
  ],
  // --- one vector per keyword after which a regex starts (qa Q14)
  ['regex after await', `async function f() { await /[//]/.test(s); require('argon2'); }`],
  ['regex after case', `switch (s) { case /[//]/.source: require('argon2'); }`],
  ['regex after delete', `delete /[//]/.lastIndex; require('argon2');`],
  ['regex after do', `do /[//]/.test(s); while (0); require('argon2');`],
  ['regex after else', `if (a) f(); else /[//]/.test(s); require('argon2');`],
  ['regex after extends', `class A extends /[//]/.constructor {} require('argon2');`],
  ['regex after in', `const k = 'x' in /[//]/; require('argon2');`],
  ['regex after instanceof', `const k = r instanceof /[//]/.constructor; require('argon2');`],
  ['regex after new', `const k = new /[//]/.constructor(); require('argon2');`],
  ['regex after throw', `throw /[//]/; require('argon2');`],
  ['regex after void', `void /[//]/; require('argon2');`],
  ['regex after yield', `function* g() { yield /[//]/; require('argon2'); }`],
  ['regex after default', `export default /[//]/; require('argon2');`],
  // --- line breaks end strings and regexes (qa Q2, Q3), U+2028/U+2029 (qa Q8)
  ['an unclosed string ends at its line break', `const a = 'it\nconst b = '//'; require('argon2');`],
  ['an unclosed double-quoted string ends at its line break', `const a = "it\nconst b = "//"; require('argon2');`],
  ['an unclosed regex ends at its line break', `const r = /a\nconst s = '/'; const u = '//'; require('argon2');`],
  ['U+2028 ends a line comment', `// note\u2028require('argon2');`],
  ['U+2029 ends a line comment', `// note\u2029require('argon2');`],
  ['U+2028 ends an unclosed regex', `const r = /a\u2028const s = '/'; const u = '//'; require('argon2');`],
  ['U+2028 inside a string does not end it (ES2019)', `const s = 'a\u2028//'; require('argon2');`],
  ['U+2029 inside a string does not end it (ES2019)', `const s = "a\u2029//"; require('argon2');`],
  // --- templates (qa Q5, Q6, Q9, Q10, Q16)
  ['`{ … }` counted inside `${…}` (a backtick in a string after it)', "const t = `${ {a: 1}['`'] }`; const u = '//'; require('argon2');"],
  ['`}` uncounted inside `${…}` (a template holding `//` after it)', "const t = `${ {a: 1} }`; const v = `//`; require('argon2');"],
  ['escaped backtick inside a template', "const t = `a\\`//`; require('argon2');"],
  ['regex right after `${`', "const t = `${/[//]/.source}`; require('argon2');"],
  ['division after a closing backtick', "const h = `4` / 2; const p = 'a/b'; const u = 'https://x.test'; require('argon2');"],
  // --- strings (qa Q17)
  ['division after a string literal', `const h = '4' / 2; const p = 'a/b'; const u = 'https://x.test'; require('argon2');`],
  // --- hashbang
  ['hashbang line is a comment (a backtick in it opens nothing)', "#!/usr/bin/env node `\nconst t = `//`; require('argon2');"],
];

/** The other side of OUT_OF_STEP: where the lexer must read a division, so the
 * real comment after it is still dropped (no false alarm). */
const OUT_OF_STEP_ALLOWED: ReadonlyArray<readonly [string, string]> = [
  ['non-null `!` then a division, then a comment', `const h = total! / 2; // 'argon2'`],
  ['division after a method named `if`', `const h = o.if(x) / 2; // 'argon2'`],
  ['division after a call in an `if` head', `if (f(x) / 2) g(); // 'argon2'`],
  ['division by a variable named `of` in a `for` head', `for (let i = of / 2; i < 1; i++) {} // 'argon2'`],
  ['division by a property named `of`', `const h = x.of / 2; // 'argon2'`],
  ['division after a property named `default`', `const h = m.default / 2; // 'argon2'`],
  ['`!=` then a name and a division', `const k = a != b / 2; // 'argon2'`],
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

  it.each(OUT_OF_STEP)('stays in step: catches %s (t_7ae3fc03 round 2)', (_label, code) => {
    expect(forbiddenModuleRefs(code, NATIVE)).toEqual(['argon2']);
  });

  it.each(OUT_OF_STEP_ALLOWED)('stays in step: does not flag %s (t_7ae3fc03 round 2)', (_label, code) => {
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
    for (const [, code] of [...CAUGHT, ...ALLOWED, ...OUT_OF_STEP, ...OUT_OF_STEP_ALLOWED]) {
      expect(codeOnly(codeOnly(code))).toBe(codeOnly(code));
    }
  });
});
