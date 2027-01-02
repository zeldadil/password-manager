#!/usr/bin/env python3
"""Mutation run for t_7ae3fc03 (literal-aware module-specifier scan + pinned call sites).

Usage: python3 mutants.py <repo-root> <absolute-output-file>

Each mutant edits files in the working tree, runs the scan suites, and restores
the files with `git checkout --`. The tree must be clean (apps/ packages/) before
the run. A mutant whose edit does not apply (text not found exactly once) is
reported as INVALID, not as killed (e.g. the lexer mutants on master).

Verdicts: KILLED = at least one test failed; SURVIVED = all green.
Source probes B1/B2/B3 and call-site mutants H11/H12 are qa's verbatim edits
(branch qa/evidence-scan-pr307, tests/evidence/t_03dc27f5-qa/qa-mutants.sh).
"""
import re
import subprocess
import sys

ROOT = sys.argv[1]
OUT = sys.argv[2]
API = f"{ROOT}/apps/services/api"
PKG = f"{ROOT}/packages/crypto"
H_API = f"{API}/tests/helpers/module-specifier-scan.ts"
H_PKG = f"{PKG}/tests/helpers/module-specifier-scan.ts"
ANSI = re.compile(r"\x1b\[[0-9;]*m")

lines: list[str] = []


def log(s: str = "") -> None:
    print(s, flush=True)
    lines.append(s)


def sh(cmd: list[str], cwd: str) -> tuple[int, str]:
    p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)
    return p.returncode, ANSI.sub("", p.stdout + p.stderr)


def suite(where: str) -> tuple[bool, list[str]]:
    """Run the scan suites; return (all green, summary lines)."""
    runs = []
    if where in ("api", "both"):
        runs.append(("api", API, ["tests/auth/unlock-security.test.ts", "tests/module-specifier-scan.test.ts"]))
    if where in ("pkg", "both"):
        runs.append(("crypto", PKG, ["tests/server-barrel-surface.test.ts", "tests/module-specifier-scan.test.ts"]))
    green = True
    out: list[str] = []
    for name, cwd, files in runs:
        code, text = sh(["npx", "vitest", "run", *files], cwd)
        green = green and code == 0
        keep = [l.strip() for l in text.splitlines() if re.match(r"^\s+(×|FAIL)|^\s+Tests\s|Error:", l)]
        out.append(f"  -- {name} (exit {code})")
        out.extend(f"     {l}" for l in keep[:8])
    return green, out


def reset() -> None:
    sh(["git", "checkout", "-q", "--", "apps", "packages"], ROOT)
    _, st = sh(["git", "status", "--porcelain", "apps", "packages"], ROOT)
    if st.strip():
        log("RESET FAILED\n" + st)
        sys.exit(2)


def apply(edits) -> bool:
    for f, mode, old, new in edits:
        s = open(f, encoding="utf-8").read()
        if mode == "append":
            s += new
        else:
            if s.count(old) != 1:
                log(f"  INVALID: {s.count(old)} occurrences of {old[:70]!r} in {f.replace(ROOT + '/', '')}")
                return False
            s = s.replace(old, new)
        open(f, "w", encoding="utf-8").write(s)
    return True


def both_helpers(old: str, new: str):
    return [(H_API, "replace", old, new), (H_PKG, "replace", old, new)]


OLD_REGEX_STRIP = "  return source.replace(/\\/\\*[\\s\\S]*?\\*\\//g, '').replace(/(^|[^:])\\/\\/.*$/gm, '$1');\n"

# --- Round 2 (qa review of PR #315, REPORT.txt §4-5). Helper anchors are raw
# strings that match the TypeScript text byte for byte.
KW_BLOCK = (
    "  'await', 'case', 'delete', 'do', 'else', 'extends', 'in', 'instanceof',\n"
    "  'new', 'return', 'throw', 'typeof', 'void', 'yield',\n"
    "  'default',\n"
    "]);\n"
)
KEYWORDS = ["await", "case", "delete", "do", "else", "extends", "in", "instanceof",
            "new", "return", "throw", "typeof", "void", "yield", "default"]
CONTROL_LINE = "const CONTROL_KEYWORDS = new Set(['if', 'while', 'for']);"


def kw_removed(kw: str) -> str:
    return KW_BLOCK.replace(f" '{kw}',", "", 1)


ROUND2 = [
    # qa's Q mutants (qa-mutants.py on branch qa/evidence-scan-pr315), each edit
    # re-anchored on the round-2 code where that code moved.
    ("Q1-no-regex-flags (equivalent per qa)", "both",
     both_helpers("            while (j < n && WORD_CHAR.test(source[j]!)) j += 1; // flags\n", "")),
    ("Q2-string-does-not-end-at-line-break", "both",
     both_helpers("while (j < n && source[j] !== ch && !endsString(source[j])) {",
                  "while (j < n && source[j] !== ch) {")),
    ("Q3-regex-does-not-end-at-line-break", "both",
     both_helpers("        while (j < n && !isLineBreak(source[j])) {\n          const r",
                  "        while (j < n) {\n          const r")),
    ("Q4-block-comment-becomes-empty", "both",
     both_helpers("      } else {\n        out += ' ';\n      }", "      } else {\n      }")),
    ("Q5-no-brace-count-in-substitution", "both",
     both_helpers("if (depth > 0) templateBraces[depth - 1]! += 1;", "void depth;")),
    ("Q6-no-brace-uncount-in-substitution", "both",
     both_helpers("if (depth > 0) templateBraces[depth - 1]! -= 1;", "void depth;")),
    ("Q7-no-whitespace-branch", "both",
     both_helpers("    if (/\\s/.test(ch)) {\n      if (isLineBreak", "    if (false) {\n      if (isLineBreak")),
    ("Q8-no-u2028-line-break", "both",
     both_helpers(r"ch === '\r' || ch === '\u2028' || ch === '\u2029'", r"ch === '\r'")),
    ("Q9-template-escape-one-char", "both",
     both_helpers("      if (ch === '\\\\') {\n        out += source.slice(i, i + 2);\n        i += 2;",
                  "      if (ch === '\\\\') {\n        out += source.slice(i, i + 1);\n        i += 1;")),
    ("Q10-no-regex-after-substitution-open", "both",
     both_helpers("        templateBraces.push(0);\n        regexAllowed = true;",
                  "        templateBraces.push(0);\n        regexAllowed = false;")),
    ("Q11-line-comments-kept", "both",
     both_helpers("    if (ch === '/' && next === '/') {\n      while", "    if (false) {\n      while")),
    ("Q12-block-comments-kept", "both", both_helpers("    if (ch === '/' && next === '*') {", "    if (false) {")),
    ("Q13-no-overlapping-tokens", "both", both_helpers("    re.lastIndex = m.index + 1;\n", "")),
    ("Q14-first-keyword-line-removed", "both",
     both_helpers("  'await', 'case', 'delete', 'do', 'else', 'extends', 'in', 'instanceof',\n", "")),
    *[(f"Q14-{kw}-removed", "both", both_helpers(KW_BLOCK, kw_removed(kw))) for kw in KEYWORDS],
    ("Q15-no-postfix-branch", "both",
     both_helpers("    if ((ch === '+' || ch === '-') && next === ch) {", "    if (false) {")),
    ("Q16-regex-after-template-end", "both",
     both_helpers("        i += 1;\n        regexAllowed = false;\n        return;",
                  "        i += 1;\n        regexAllowed = true;\n        return;")),
    ("Q17-string-end-regex-allowed", "both",
     both_helpers("      i = j;\n      regexAllowed = false;\n      continue;\n    }\n    if (ch === '`')",
                  "      i = j;\n      regexAllowed = true;\n      continue;\n    }\n    if (ch === '`')")),
    ("Q18-afterDot-never-set", "both",
     both_helpers("    afterDot = ch === '.' && next !== '.' && source[i - 2] !== '.';", "    afterDot = false;")),
    ("Q19-api-rule-constant-drops-argon2-browser", "api",
     [(f"{API}/tests/helpers/server-derivation-rules.ts", "replace", "'argon2-browser', ", "")]),
    # Round-2 fixes: each new lexer rule, disabled or loosened.
    ("N1-no-non-null-postfix (qa P1/P1b/P3b)", "both",
     both_helpers("    if (ch === '!' && !regexAllowed && !wasLineBreak) {", "    if (false) {")),
    ("N2-non-null-ignores-line-break", "both",
     both_helpers("    if (ch === '!' && !regexAllowed && !wasLineBreak) {", "    if (ch === '!' && !regexAllowed) {")),
    ("N3-non-null-ignores-operand-context", "both",
     both_helpers("    if (ch === '!' && !regexAllowed && !wasLineBreak) {", "    if (ch === '!' && !wasLineBreak) {")),
    ("N4-whitespace-line-break-not-recorded", "both",
     both_helpers("      if (isLineBreak(ch)) lineBreak = true;\n", "")),
    ("N5-multiline-block-comment-not-a-line-break", "both",
     both_helpers("        lineBreak = true;\n        out += '\\n';", "        out += '\\n';")),
    ("N6-multiline-block-comment-becomes-a-space", "both",
     both_helpers("        lineBreak = true;\n        out += '\\n';", "        lineBreak = true;\n        out += ' ';")),
    ("N7-control-head-paren-is-a-plain-paren (qa D)", "both",
     both_helpers("      regexAllowed = (parens.pop() ?? '') !== '';", "      parens.pop();\n      regexAllowed = false;")),
    ("N8-regex-after-every-paren", "both",
     both_helpers("      regexAllowed = (parens.pop() ?? '') !== '';", "      parens.pop();\n      regexAllowed = true;")),
    ("N9-control-keyword-never-recorded", "both",
     both_helpers("      if (!wasAfterDot && CONTROL_KEYWORDS.has(word)) controlNext = word;",
                  "      if (false) controlNext = word;")),
    ("N10-control-keyword-ignores-member-access", "both",
     both_helpers("      if (!wasAfterDot && CONTROL_KEYWORDS.has(word)) controlNext = word;",
                  "      if (CONTROL_KEYWORDS.has(word)) controlNext = word;")),
    ("N11-no-for-await", "both",
     both_helpers("      else if (!wasAfterDot && word === 'await' && wasControlNext === 'for') controlNext = 'for';\n", "")),
    *[(f"N12-control-{kw}-removed", "both",
       both_helpers(CONTROL_LINE, CONTROL_LINE.replace(f"'{kw}', ", "").replace(f", '{kw}'", "")))
      for kw in ["if", "while", "for"]],
    ("N13-for-of-never-a-keyword", "both",
     both_helpers("      const forOf = word === 'of' && wasBindingEnd && parens[parens.length - 1] === 'for';",
                  "      const forOf = false;")),
    ("N14-for-of-ignores-binding-end", "both",
     both_helpers("word === 'of' && wasBindingEnd && parens", "word === 'of' && parens")),
    ("N15-of-a-keyword-outside-for-heads (qa P2)", "both",
     both_helpers("word === 'of' && wasBindingEnd && parens[parens.length - 1] === 'for';",
                  "word === 'of' && wasBindingEnd;")),
    ("N16-of-back-in-the-keyword-set (qa P2)", "both",
     both_helpers("  'new', 'return', 'throw',", "  'new', 'of', 'return', 'throw',")),
    ("N17-brace-is-not-a-binding-end", "both",
     both_helpers("      bindingEnd = true; // `for (const { a } of …`\n", "")),
    ("N18-bracket-is-not-a-binding-end", "both",
     both_helpers("    bindingEnd = ch === ']';", "    bindingEnd = false;")),
    ("N19-name-is-not-a-binding-end", "both",
     both_helpers("      bindingEnd = true;\n      out += word;", "      out += word;")),
    ("N20-crlf-continuation-skips-two (qa P4)", "both",
     both_helpers(r"source.startsWith('\r\n', j + 1) ? 3 : 2", r"source.startsWith('\r\n', j + 1) ? 2 : 2")),
    ("N21-string-ends-at-u2028", "both",
     both_helpers(r"  return ch === '\n' || ch === '\r';", "  return isLineBreak(ch);")),
    ("N22-no-hashbang", "both", both_helpers("  if (source.startsWith('#!')) {", "  if (false) {")),
]

MUTANTS = [
    # --- qa source probes (t_03dc27f5): the scan must now kill them
    ("B1-string-with-double-slash-same-line", "api",
     [(f"{API}/src/auth/change-password.ts", "append", "",
       "\nconst qaSep = 'a//b'; export async function qaK() { return import('argon2'); } void qaSep;\n")]),
    ("B2-glob-string-opens-block-comment", "api",
     [(f"{API}/src/auth/change-password.ts", "append", "",
       "\nexport const qaGlob = 'src/*';\nexport async function qaK() { return import('argon2'); }\n/** end of qa probe */\n")]),
    ("B3-regex-literal-slash-same-line", "pkg",
     [(f"{PKG}/src/aead.ts", "append", "",
       "\nimport { createRequire as qaCr } from 'node:module';\n"
       "export const qaK = (s: string) => [s.replace(/\\//g, '_'), qaCr(import.meta.url)('argon2')];\n")]),
    ("B4-runtime-built-specifier (documented limit, expected to survive)", "pkg",
     [(f"{PKG}/src/aead.ts", "append", "", "\nexport async function qaK() { return import('arg' + 'on2'); }\n")]),
    # --- qa call-site mutants (t_03dc27f5), verbatim edits
    ("H11-api-callsite-narrowed", "api",
     [(f"{API}/tests/auth/unlock-security.test.ts", "replace",
       "forbiddenModuleRefs(source, API_FORBIDDEN_MODULES)", "forbiddenModuleRefs(source, ['argon2'])")]),
    ("H12-crypto-callsite-typo", "pkg",
     [(f"{PKG}/tests/server-barrel-surface.test.ts", "replace",
       "forbiddenModuleRefs(code, ['argon2'])", "forbiddenModuleRefs(code, ['argon2x'])")]),
    ("H13-api-scan-reads-codeOnly-first (equivalent: codeOnly is idempotent)", "api",
     [(f"{API}/tests/auth/unlock-security.test.ts", "replace",
       "forbiddenModuleRefs(source, API_FORBIDDEN_MODULES)", "forbiddenModuleRefs(code, API_FORBIDDEN_MODULES)")]),
    # --- further call-site mutants on the new scan functions
    ("C1-api-drops-removed-name-check", "api",
     [(f"{API}/tests/auth/unlock-security.test.ts", "replace",
       "      offenders.push(`${file}: removed function`);\n", "")]),
    ("C2-api-walk-skips-subdirectories", "api",
     [(f"{API}/tests/auth/unlock-security.test.ts", "replace",
       "isDirectory()) walk(rel);", "isDirectory()) void rel;")]),
    ("C3-crypto-call-site-back-to-old-regex-stripper", "pkg",
     [(f"{PKG}/tests/server-barrel-surface.test.ts", "replace",
       "import { codeOnly, forbiddenModuleRefs } from './helpers/module-specifier-scan';",
       "import { forbiddenModuleRefs } from './helpers/module-specifier-scan';\n"
       "const codeOnly = (s: string) => s.replace(/\\/\\*[\\s\\S]*?\\*\\//g, '').replace(/(^|[^:])\\/\\/.*$/gm, '$1');")]),
    ("C4-api-rule-constant-drops-crypto-client", "api",
     [(f"{API}/tests/helpers/server-derivation-rules.ts", "replace",
       ", '@password-manager/crypto/client'] as const", "] as const")]),
    # --- lexer mutants (same edit in both helper copies, so parity stays green)
    ("L0-helper-back-to-regex-stripper", "both",
     both_helpers("export function codeOnly(source: string): string {\n",
                  "export function codeOnly(source: string): string {\n" + OLD_REGEX_STRIP)),
    ("L1-no-string-literals", "both", both_helpers("if (ch === \"'\" || ch === '\"') {", "if (false) {")),
    ("L2-no-regex-literals", "both", both_helpers("      if (regexAllowed) {\n", "      if (false) {\n")),
    ("L3-no-template-literals", "both", both_helpers("    if (ch === '`') {\n", "    if (false) {\n")),
    ("L4-no-return-to-template-after-substitution", "both",
     both_helpers("if (depth > 0 && templateBraces[depth - 1] === 0) {", "if (false) {")),
    ("L5-regex-allowed-after-bracket", "both",
     both_helpers("    regexAllowed = ch !== ']';", "    regexAllowed = true;")),
    ("L6-regex-after-postfix", "both",
     both_helpers("regexAllowed = false; // postfix", "regexAllowed = true; // postfix")),
    ("L7-keyword-check-ignores-member-access", "both",
     both_helpers("regexAllowed = !wasAfterDot && (REGEX_AFTER_KEYWORD.has(word) || forOf);",
                  "regexAllowed = REGEX_AFTER_KEYWORD.has(word) || forOf;")),
    ("L8-division-after-block-end", "both",
     both_helpers("regexAllowed = true; // end of a block", "regexAllowed = false; // end of a block")),
    ("L9-no-regex-character-class", "both", both_helpers("if (r === '[') inClass = true;", "if (r === '[') void r;")),
    ("L10-no-escape-in-regex", "both",
     both_helpers("          if (r === '\\\\') {\n            j += 2;", "          if (r === '\\\\') {\n            j += 1;")),
    ("L11-no-escape-in-string", "both",
     both_helpers(r"if (source[j] === '\\') j += source.startsWith('\r\n', j + 1) ? 3 : 2;",
                  r"if (source[j] === '\\') j += 1;")),
    ("L12-unterminated-block-comment-dropped", "both",
     both_helpers("        out += source.slice(i);\n        break;", "        break;")),
    ("L13-no-keyword-regex-context", "both",
     both_helpers("  'new', 'return', 'throw', 'typeof', 'void', 'yield',\n", "")),
    ("P1-helper-copies-drift (api copy only)", "api",
     [(H_API, "replace", "regexAllowed = true; // end of a block", "regexAllowed = false; // end of a block")]),
] + ROUND2

_, head = sh(["git", "log", "-1", "--format=%H %s"], ROOT)
log(f"HEAD {head.strip()}")
_, st = sh(["git", "status", "--porcelain", "apps", "packages"], ROOT)
if st.strip():
    log("TREE NOT CLEAN\n" + st)
    sys.exit(1)

log("== control (no mutation)")
ok, out = suite("both")
for l in out:
    log(l)
log(f"  => {'GREEN' if ok else 'RED (control must be green)'}")

tally = {"KILLED": 0, "SURVIVED": 0, "INVALID": 0}
for mid, where, edits in MUTANTS:
    log(f"== {mid} [{where}]")
    if not apply(edits):
        tally["INVALID"] += 1
        reset()
        continue
    ok, out = suite(where)
    for l in out:
        log(l)
    verdict = "SURVIVED" if ok else "KILLED"
    tally[verdict] += 1
    log(f"  => {verdict}")
    reset()

log(f"== tally {tally}")
_, st = sh(["git", "status", "--porcelain", "apps", "packages"], ROOT)
log(f"== final status: {len([l for l in st.splitlines() if l.strip()])} dirty paths")
open(OUT, "w", encoding="utf-8").write("\n".join(lines) + "\n")
