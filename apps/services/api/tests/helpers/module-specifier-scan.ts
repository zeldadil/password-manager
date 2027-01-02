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
 * Known limits (accepted):
 *   - a specifier assembled at run time (`'arg' + 'on2'`, `String.fromCharCode(…)`)
 *     is not a literal and is not seen. The api has no `argon2` dependency, and
 *     code review covers that case;
 *   - `codeOnly` is a lexer, not a parser. It tells a regex literal from a
 *     division by the previous token: a `/` is a division after a name, a
 *     number, a literal, `)`, `]`, postfix `++`/`--` or a TypeScript non-null
 *     `!`, and starts a regex everywhere else (after an operator, a keyword
 *     such as `return` or `typeof`, `{`, `}`, or the `)` that closes the head of
 *     `if`/`while`/`for`). If that reading is wrong, the lexer falls out of step
 *     with the real literals, and a later `//` or `/*` inside a real string can
 *     then be read as a comment: the code after it is hidden, up to the end of
 *     the line for `//` and up to the next `*\/` (across lines) for `/*`. The
 *     reading differs from the language only in two shapes, and both need code
 *     that TypeScript rejects: a `}` that closes an object literal or a
 *     function/class expression directly followed by a division (arithmetic on
 *     an object type), and a prefix `++`/`--` directly followed by a regex
 *     literal (an invalid increment target). The self-tests pin every other
 *     case, including each keyword, `)` of a control head, the non-null `!`,
 *     templates with nested `${…}`, escapes, CRLF line continuations and
 *     U+2028/U+2029 (see the t_7ae3fc03 vectors);
 *   - `.tsx`/JSX text is not lexed (the scanned trees hold only `.ts` files).
 *
 * This file is kept byte-identical in packages/crypto/tests/helpers/ and
 * apps/services/api/tests/helpers/; the api self-test fails if the copies drift.
 *
 * AR-4: no secret, key or password appears here.
 */

/** Keywords after which a `/` starts a regex literal (not a division).
 * Contextual words that can also be plain names (`of`, `let`, `async`, …) are
 * left out: after a name, a `/` is a division (qa probe P2, `const of = 4`). */
const REGEX_AFTER_KEYWORD = new Set([
  'await', 'case', 'delete', 'do', 'else', 'extends', 'in', 'instanceof',
  'new', 'return', 'throw', 'typeof', 'void', 'yield',
  'default',
]);

/** Keywords whose `( … )` head is followed by a statement, so a `/` right after
 * the closing `)` starts a regex (`if (x) /re/.test(s)`), not a division. */
const CONTROL_KEYWORDS = new Set(['if', 'while', 'for']);

const WORD_CHAR = /[A-Za-z0-9_$\u0080-\uffff]/;

/** Line terminators: they end a line comment and a regex literal. */
function isLineBreak(ch: string | undefined): boolean {
  return ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029';
}

/** Characters that end an unterminated string literal. U+2028/U+2029 are
 * allowed inside a string (ES2019), so they do not end it. */
function endsString(ch: string | undefined): boolean {
  return ch === '\n' || ch === '\r';
}

/** Strip block and line comments, keep all code verbatim. String ('…', "…"),
 * template (`…${…}…`) and regex (/…/) literals are copied as they are, so a
 * `//` or `/*` inside one is not a comment. A block comment becomes one space
 * (no token merging), or one line break if it spans lines; a line comment is
 * dropped up to its line break. */
export function codeOnly(source: string): string {
  const n = source.length;
  let out = '';
  let i = 0;
  /** True when a `/` here would start a regex literal, false for a division. */
  let regexAllowed = true;
  /** True right after a member-access `.` (so `x.return` is a name, not a keyword). */
  let afterDot = false;
  /** The control keyword (`if`, `while`, `for`) right before, or '' (`for await` keeps `for`). */
  let controlNext = '';
  /** One entry per open `(`: the control keyword whose head it opens, or ''. */
  const parens: string[] = [];
  /** True when the previous token can end a `for (… of` binding: a name, `]` or `}`. */
  let bindingEnd = false;
  /** True when a line terminator lies between the previous token and this one. */
  let lineBreak = false;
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

  if (source.startsWith('#!')) {
    // Hashbang line: a comment up to the first line terminator.
    while (i < n && !isLineBreak(source[i])) i += 1;
  }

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
      // A block comment that spans lines counts as a line break (as in the
      // language), and becomes one, so that codeOnly stays idempotent.
      if (/[\n\r\u2028\u2029]/.test(source.slice(i + 2, end))) {
        lineBreak = true;
        out += '\n';
      } else {
        out += ' ';
      }
      i = end + 2;
      continue;
    }
    if (/\s/.test(ch)) {
      if (isLineBreak(ch)) lineBreak = true;
      out += ch;
      i += 1;
      continue;
    }

    const wasAfterDot = afterDot;
    afterDot = false;
    const wasControlNext = controlNext;
    controlNext = '';
    const wasBindingEnd = bindingEnd;
    bindingEnd = false;
    const wasLineBreak = lineBreak;
    lineBreak = false;

    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < n && source[j] !== ch && !endsString(source[j])) {
        // `\` + CRLF is one line continuation: skip all three characters.
        if (source[j] === '\\') j += source.startsWith('\r\n', j + 1) ? 3 : 2;
        else j += 1;
      }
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
      bindingEnd = true; // `for (const { a } of …`
      continue;
    }
    if (ch === '(') {
      parens.push(wasControlNext);
      out += ch;
      i += 1;
      regexAllowed = true;
      continue;
    }
    if (ch === ')') {
      out += ch;
      i += 1;
      // After `if (…)`, `while (…)`, `for (…)` a statement follows (maybe a regex);
      // after any other `)` a `/` is a division.
      regexAllowed = (parens.pop() ?? '') !== '';
      continue;
    }
    if (WORD_CHAR.test(ch)) {
      let j = i + 1;
      while (j < n && WORD_CHAR.test(source[j]!)) j += 1;
      const word = source.slice(i, j);
      // `of` is a keyword only right after the binding of a `for (… of` head;
      // anywhere else it is a plain name (`const of = 4; of / 2`, qa probe P2).
      const forOf = word === 'of' && wasBindingEnd && parens[parens.length - 1] === 'for';
      regexAllowed = !wasAfterDot && (REGEX_AFTER_KEYWORD.has(word) || forOf);
      if (!wasAfterDot && CONTROL_KEYWORDS.has(word)) controlNext = word;
      else if (!wasAfterDot && word === 'await' && wasControlNext === 'for') controlNext = 'for';
      bindingEnd = true;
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
    if (ch === '!' && !wasLineBreak) {
      // A `!` on the same line as the previous token leaves the regex/division
      // reading as it is: right after an operand it is the TypeScript non-null
      // postfix (`total! / 2` is a division, qa probe P1), elsewhere it is a
      // prefix `!` (`= !/re/.test(s)`). After a line break it starts a new
      // statement (`!/re/.test(s)`), so the default branch below applies.
      out += ch;
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
    afterDot = ch === '.' && next !== '.' && source[i - 2] !== '.';
    regexAllowed = ch !== ']';
    bindingEnd = ch === ']'; // `for (const [a] of …`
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
