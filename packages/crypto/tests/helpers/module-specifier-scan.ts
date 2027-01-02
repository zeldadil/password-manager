/** @fileoverview Static module-reference scan for "no server derivation" guards
 * (t_03dc27f5, follow-up of t_5702439c; ADR-008 C §8).
 *
 * Test type: test helper (pure, no I/O).
 *
 * The earlier scans matched only `from '<pkg>'` (api) or `from`/`import(` (crypto),
 * so `import('argon2')` (api, qa mutant Q6b) and
 * `createRequire(import.meta.url)('argon2')` (crypto, qa mutant Q2) went through.
 * Matching call shapes one by one is a losing game (`require`, `createRequire(…)(…)`,
 * `module.require`, `require.resolve`, a specifier held in a const, …). Instead this
 * helper reports every quoted token in the CODE (comments stripped) that is a
 * forbidden module specifier. Loading a module by name needs that name as a
 * string somewhere, so one rule covers every call form.
 *
 * Tokens are found with an overlapping scan (every quote character is tried as an
 * opening quote), so a stray apostrophe or a quote inside a regex literal earlier
 * on the line cannot shift the pairing and hide a specifier.
 *
 * Known limit (accepted; deliberate evasion only): a specifier assembled at run
 * time (`'arg' + 'on2'`, `String.fromCharCode(…)`) is not a literal and is not
 * seen. The api has no `argon2` dependency, and code review covers that case.
 *
 * This file is kept byte-identical in packages/crypto/tests/helpers/ and
 * apps/services/api/tests/helpers/; the api self-test fails if the copies drift.
 *
 * AR-4: no secret, key or password appears here.
 */

/** Strip block and line comments, keep code only (a `//` right after `:` is kept,
 * so `https://` inside a string survives). */
export function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** Every quote-delimited token (no whitespace, no quote inside) in `code`, found
 * with overlapping matches: `'a'b'` yields both `a` and `b`. */
export function quotedTokens(code: string): string[] {
  const out: string[] = [];
  const re = /(['"`])((?:\\.|[^'"`\\\s])+)\1/g;
  for (let m = re.exec(code); m !== null; m = re.exec(code)) {
    out.push(m[2]!.replace(/\\(.)/g, '$1'));
    re.lastIndex = m.index + 1;
  }
  return out;
}

/** True when `spec` names package `pkg`: the bare name, a subpath (`pkg/x`),
 * or a path through node_modules (`../node_modules/pkg`, `…/node_modules/pkg/x`). */
export function namesPackage(spec: string, pkg: string): boolean {
  const escaped = pkg.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  return new RegExp(`^(?:.*[\\\\/]node_modules[\\\\/])?${escaped}(?:[\\\\/].*)?$`).test(spec);
}

/** Forbidden module specifiers referenced by `source` (comments ignored). */
export function forbiddenModuleRefs(source: string, forbiddenPkgs: readonly string[]): string[] {
  return quotedTokens(codeOnly(source)).filter((s) => forbiddenPkgs.some((p) => namesPackage(s, p)));
}
