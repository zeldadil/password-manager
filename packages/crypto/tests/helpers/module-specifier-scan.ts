/** @fileoverview Static module-reference scan for "no server derivation" guards
 * (t_03dc27f5, follow-up of t_5702439c; ADR-008 C §8; literal-aware comment
 * stripping since t_7ae3fc03).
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
 * Comments are stripped by a small lexer (`codeOnly`) that knows string,
 * template and regex literals. The old regex stripper read the `//` in
 * `'a//b'`, the `/*` in `'src/*'` and the `//` in the regex `/\//g` as comment
 * starts, and dropped the real code after them (qa probes B1, B2, B3 on t_03dc27f5).
 *
 * Tokens are found with an overlapping scan (every quote character is tried as an
 * opening quote), so a stray apostrophe or a quote inside a regex literal earlier
 * on the line cannot shift the pairing and hide a specifier.
 *
 * Known limits (accepted; deliberate evasion only):
 *   - a specifier assembled at run time (`'arg' + 'on2'`, `String.fromCharCode(…)`)
 *     is not a literal and is not seen. The api has no `argon2` dependency, and
 *     code review covers that case;
 *   - `codeOnly` tells a regex literal from a division by the previous token,
 *     without a parser. After `)`, `]`, a name, a number, a literal, `++` or `--`,
 *     a `/` is read as a division, so a regex literal right after the `)` of
 *     `if (…)` or `while (…)` is misread (`if (x) /\//.test(s)` hides the rest of
 *     that line). Reading a division as a regex only keeps comment text as code,
 *     which can raise a false alarm but never hides code. String and regex
 *     literals end at a line break, so a misread never spreads past its line
 *     (block comments and templates span lines, as in the language).
 *
 * This file is kept byte-identical in packages/crypto/tests/helpers/ and
 * apps/services/api/tests/helpers/; the api self-test fails if the copies drift.
 *
 * AR-4: no secret, key or password appears here.
 */

/** Keywords after which a `/` starts a regex literal (not a division). */
const REGEX_AFTER_KEYWORD = new Set([
  'await', 'case', 'delete', 'do', 'else', 'extends', 'in', 'instanceof',
  'new', 'of', 'return', 'throw', 'typeof', 'void', 'yield',
]);

const WORD_CHAR = /[A-Za-z0-9_$\u0080-\uffff]/;

function isLineBreak(ch: string | undefined): boolean {
  return ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029';
}

/** Strip block and line comments, keep all code verbatim. String ('…', "…"),
 * template (`…${…}…`) and regex (/…/) literals are copied as they are, so a
 * `//` or `/*` inside one is not a comment. A block comment becomes one space
 * (no token merging); a line comment is dropped up to its line break. */
export function codeOnly(source: string): string {
  const n = source.length;
  let out = '';
  let i = 0;
  /** True when a `/` here would start a regex literal, false for a division. */
  let regexAllowed = true;
  /** True right after a member-access `.` (so `x.return` is a name, not a keyword). */
  let afterDot = false;
  /** One entry per open `${`: count of plain `{` still open inside it. */
  const templateBraces: number[] = [];

  /** Copy a template literal body from `i` (just after a backtick, or after the
   * `}` that closes a `${`) up to its closing backtick or the next `${`. */
  const templateBody = (): void => {
    while (i < n) {
      const ch = source[i]!;
      if (ch === '\\') {
        out += source.slice(i, i + 2);
        i += 2;
      } else if (ch === '`') {
        out += ch;
        i += 1;
        regexAllowed = false;
        return;
      } else if (ch === '$' && source[i + 1] === '{') {
        out += '${';
        i += 2;
        templateBraces.push(0);
        regexAllowed = true;
        return;
      } else {
        out += ch;
        i += 1;
      }
    }
  };

  while (i < n) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (ch === '/' && next === '/') {
      while (i < n && !isLineBreak(source[i])) i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      if (end === -1) {
        // Unterminated: keep the rest as code (a false alarm, never a hidden line).
        out += source.slice(i);
        break;
      }
      out += ' ';
      i = end + 2;
      continue;
    }
    if (/\s/.test(ch)) {
      out += ch;
      i += 1;
      continue;
    }

    const wasAfterDot = afterDot;
    afterDot = false;

    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < n && source[j] !== ch && !isLineBreak(source[j])) j += source[j] === '\\' ? 2 : 1;
      if (source[j] === ch) j += 1;
      out += source.slice(i, j);
      i = j;
      regexAllowed = false;
      continue;
    }
    if (ch === '`') {
      out += ch;
      i += 1;
      templateBody();
      continue;
    }
    if (ch === '/') {
      if (regexAllowed) {
        let j = i + 1;
        let inClass = false;
        while (j < n && !isLineBreak(source[j])) {
          const r = source[j]!;
          if (r === '\\') {
            j += 2;
            continue;
          }
          j += 1;
          if (r === '[') inClass = true;
          else if (r === ']') inClass = false;
          else if (r === '/' && !inClass) {
            while (j < n && WORD_CHAR.test(source[j]!)) j += 1; // flags
            break;
          }
        }
        out += source.slice(i, j);
        i = j;
        regexAllowed = false;
      } else {
        out += ch;
        i += 1;
        regexAllowed = true;
      }
      continue;
    }
    if (ch === '{') {
      const depth = templateBraces.length;
      if (depth > 0) templateBraces[depth - 1]! += 1;
      out += ch;
      i += 1;
      regexAllowed = true;
      continue;
    }
    if (ch === '}') {
      out += ch;
      i += 1;
      const depth = templateBraces.length;
      if (depth > 0 && templateBraces[depth - 1] === 0) {
        templateBraces.pop();
        templateBody();
        continue;
      }
      if (depth > 0) templateBraces[depth - 1]! -= 1;
      regexAllowed = true; // end of a block: a statement (maybe a regex) follows
      continue;
    }
    if (WORD_CHAR.test(ch)) {
      let j = i + 1;
      while (j < n && WORD_CHAR.test(source[j]!)) j += 1;
      const word = source.slice(i, j);
      regexAllowed = !wasAfterDot && REGEX_AFTER_KEYWORD.has(word);
      out += word;
      i = j;
      continue;
    }
    if ((ch === '+' || ch === '-') && next === ch) {
      out += ch + ch;
      i += 2;
      regexAllowed = false; // postfix `x++ / y` reads as a division
      continue;
    }
    out += ch;
    i += 1;
    afterDot = ch === '.' && next !== '.' && source[i - 2] !== '.';
    regexAllowed = ch !== ')' && ch !== ']';
  }
  return out;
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
