/** @fileoverview Self-test of the api "no server derivation" module scan (t_03dc27f5).
 *
 * Test type: unit (pure; reads two helper files for the parity check, no server).
 *
 * `tests/auth/unlock-security.test.ts` scans src/ with `forbiddenModuleRefs` and
 * `API_FORBIDDEN_MODULES`. qa mutant Q6b (t_5702439c) showed that the old
 * `from '…'`-only regex missed `import('argon2')`. This file pins every loading
 * form, for every forbidden specifier, plus the code the scan must let through,
 * and keeps the helper byte-identical to its packages/crypto copy.
 *
 * AR-4: no secret, key or password appears here.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { forbiddenModuleRefs } from './helpers/module-specifier-scan';
import { API_FORBIDDEN_MODULES } from './helpers/server-derivation-rules';

/** Loading forms; `M` is replaced by the forbidden specifier. */
const FORMS: ReadonlyArray<readonly [string, string]> = [
  ['static import', `import x from 'M';`],
  ['side-effect import', `import "M";`],
  ['type-only import', `import type { X } from 'M';`],
  ['re-export', `export * from 'M';`],
  ['dynamic import — qa Q6b shape', `export async function qaServerKdf() { return import('M'); }`],
  ['dynamic import, template literal', 'const m = await import(`M`);'],
  ['require', `const a = require('M');`],
  ['require.resolve', `const p = require.resolve("M");`],
  ['createRequire(import.meta.url)(…)', `const a = createRequire(import.meta.url)('M');`],
  ['createRequire bound to a const', `const req = createRequire(import.meta.url);\nreq('M');`],
  ['specifier held in a const', `const name = 'M';\nawait import(name);`],
  ['subpath', `require('M/sub/path.js');`],
];

const CASES = API_FORBIDDEN_MODULES.flatMap((mod) =>
  FORMS.map(([label, tpl]) => [label, mod, tpl.replaceAll('M', mod)] as const),
);

const ALLOWED: ReadonlyArray<readonly [string, string]> = [
  ['server crypto barrel', `import { encrypt } from '@password-manager/crypto';`],
  ['kdf-params subpath', `import { KDF_PARAMS } from '@password-manager/crypto/kdf-params';`],
  ['algorithm name in a response', `const p = { algorithm: 'argon2id' };`],
  ['comment naming the binding', `// the server never imports 'argon2' (ADR-008 C §8)`],
  ['block comment naming the client entry', `/* '@password-manager/crypto/client' is browser-only */`],
  ['line comment after a string holding `//`', `const u = 'a//b'; // never 'argon2-browser'`],
  ['block comment after a glob string', `const g = 'src/*'; /* '@password-manager/crypto/client' */`],
];

/** qa probes on t_03dc27f5, verbatim (t_7ae3fc03): a `//` or `/*` inside a string
 * or regex literal must not hide the real import that follows. */
const QA_LITERAL_PROBES: ReadonlyArray<readonly [string, string]> = [
  ['B1 — `//` inside a string', `\nconst qaSep = 'a//b'; export async function qaK() { return import('argon2'); } void qaSep;\n`],
  [
    'B2 — `/*` of a glob string',
    `\nexport const qaGlob = 'src/*';\nexport async function qaK() { return import('argon2'); }\n/** end of qa probe */\n`,
  ],
  [
    'B3 — regex literal /\\//g (shape of src/auth/jwt.ts:33)',
    `\nimport { createRequire as qaCr } from 'node:module';\nexport const qaK = (s: string) => [s.replace(/\\//g, '_'), qaCr(import.meta.url)('argon2')];\n`,
  ],
  // qa round 1 on PR #315 (REPORT.txt §3), verbatim: a regex/division misread must
  // not put the lexer out of step. The full vector set is in the crypto self-test.
  ['P1 — non-null `!` then a division', `const h = total! / 2; const p = 'a/b'; const u = 'https://x.test'; import('argon2');\n`],
  [
    'P1b — non-null `!`, glob string, import on the next line',
    `const h = total! / 2; const p = 'a/b'; const g = 'src/*';\nexport async function k() { return import('argon2'); }\nconst z = 1; /* end */\n`,
  ],
  [
    'P3b — `]` then non-null `!` then a division',
    `const n = { a: 1 }.a; const y = [n][0]! / 2; const p = 'a/b'; const u = 'http://x'; import('argon2');\n`,
  ],
  [
    'P2 — a variable named `of`',
    `const of = 4; const y = of / 2; const p = 'a/b'; const u = 'https://x.test'; import('argon2');\n`,
  ],
  ['P4 — CRLF line continuation inside a string', "const s = 'a\\\r\n// '; import('argon2');\r\n"],
  ['D — regex right after `if (…)`', `if (x) /\\//.test(s); import('argon2');\n`],
];

describe('t_03dc27f5: api module scan (argon2, argon2-browser, crypto/client)', () => {
  it('rule list is the reviewed one', () => {
    expect([...API_FORBIDDEN_MODULES]).toEqual(['argon2', 'argon2-browser', '@password-manager/crypto/client']);
  });

  it.each(CASES)('catches %s of %s', (_label, mod, code) => {
    expect(forbiddenModuleRefs(code, API_FORBIDDEN_MODULES).length).toBeGreaterThan(0);
    // The hit names the forbidden package itself (or a subpath of it).
    expect(forbiddenModuleRefs(code, [mod]).length).toBeGreaterThan(0);
  });

  it('catches qa mutant Q6b verbatim', () => {
    const q6b = "\nexport async function qaServerKdf() { return import('argon2'); }\n";
    expect(forbiddenModuleRefs(q6b, API_FORBIDDEN_MODULES)).toEqual(['argon2']);
  });

  it.each(QA_LITERAL_PROBES)('catches qa probe %s', (_label, code) => {
    expect(forbiddenModuleRefs(code, API_FORBIDDEN_MODULES)).toEqual(['argon2']);
  });

  it.each(ALLOWED)('does not flag %s', (_label, code) => {
    expect(forbiddenModuleRefs(code, API_FORBIDDEN_MODULES)).toEqual([]);
  });

  it('helper is byte-identical to packages/crypto/tests/helpers/module-specifier-scan.ts', () => {
    const here = import.meta.dirname;
    const api = readFileSync(join(here, 'helpers/module-specifier-scan.ts'), 'utf8');
    const crypto = readFileSync(
      join(here, '../../../../packages/crypto/tests/helpers/module-specifier-scan.ts'),
      'utf8',
    );
    expect(api).toBe(crypto);
  });
});
