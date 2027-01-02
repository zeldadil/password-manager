#!/usr/bin/env python3
"""qa extra mutants for PR #315 (t_7ae3fc03) — lexer branches the implementer's list did not cover.

Usage: python3 qa-mutants.py <repo-root> <absolute-output-file>
Harness identical in behaviour to tests/evidence/t_7ae3fc03/mutants.py (apply -> run scan suites -> git checkout),
a mutant whose edit does not match exactly once is INVALID.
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
lines = []


def log(s=""):
    print(s, flush=True)
    lines.append(s)


def sh(cmd, cwd):
    p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)
    return p.returncode, ANSI.sub("", p.stdout + p.stderr)


def suite(where):
    runs = []
    if where in ("api", "both"):
        runs.append(("api", API, ["tests/auth/unlock-security.test.ts", "tests/module-specifier-scan.test.ts"]))
    if where in ("pkg", "both"):
        runs.append(("crypto", PKG, ["tests/server-barrel-surface.test.ts", "tests/module-specifier-scan.test.ts"]))
    green = True
    out = []
    for name, cwd, files in runs:
        code, text = sh(["npx", "vitest", "run", *files], cwd)
        green = green and code == 0
        keep = [l.strip() for l in text.splitlines() if re.match(r"^\s+(×|FAIL)|^\s+Tests\s|Error:|timed out", l)]
        out.append(f"  -- {name} (exit {code})")
        out.extend(f"     {l}" for l in keep[:8])
    return green, out


def reset():
    sh(["git", "checkout", "-q", "--", "apps", "packages"], ROOT)
    _, st = sh(["git", "status", "--porcelain", "apps", "packages"], ROOT)
    if st.strip():
        log("RESET FAILED\n" + st)
        sys.exit(2)


def apply(edits):
    for f, old, new in edits:
        s = open(f, encoding="utf-8").read()
        if s.count(old) != 1:
            log(f"  INVALID: {s.count(old)} occurrences of {old[:70]!r}")
            return False
        open(f, "w", encoding="utf-8").write(s.replace(old, new))
    return True


def both(old, new):
    return [(H_API, old, new), (H_PKG, old, new)]


MUTANTS = [
    ("Q1-no-regex-flags", both("            while (j < n && WORD_CHAR.test(source[j]!)) j += 1; // flags\n", "")),
    ("Q2-string-does-not-end-at-line-break",
     both("while (j < n && source[j] !== ch && !isLineBreak(source[j])) j +=", "while (j < n && source[j] !== ch) j +=")),
    ("Q3-regex-does-not-end-at-line-break",
     both("        while (j < n && !isLineBreak(source[j])) {\n          const r", "        while (j < n) {\n          const r")),
    ("Q4-block-comment-becomes-empty", both("      out += ' ';\n      i = end + 2;", "      i = end + 2;")),
    ("Q5-no-brace-count-in-substitution", both("if (depth > 0) templateBraces[depth - 1]! += 1;", "void depth;")),
    ("Q6-no-brace-uncount-in-substitution", both("if (depth > 0) templateBraces[depth - 1]! -= 1;", "void depth;")),
    ("Q7-no-whitespace-branch",
     both("    if (/\\s/.test(ch)) {\n      out += ch;", "    if (false) {\n      out += ch;")),
    ("Q8-no-u2028-line-break", both("ch === '\\r' || ch === '\\u2028' || ch === '\\u2029'", "ch === '\\r'")),
    ("Q9-template-escape-one-char", both("      if (ch === '\\\\') {\n        out += source.slice(i, i + 2);\n        i += 2;",
                                          "      if (ch === '\\\\') {\n        out += source.slice(i, i + 1);\n        i += 1;")),
    ("Q10-no-regex-after-substitution-open",
     both("        templateBraces.push(0);\n        regexAllowed = true;", "        templateBraces.push(0);\n        regexAllowed = false;")),
    ("Q11-line-comments-kept", both("    if (ch === '/' && next === '/') {\n      while", "    if (false) {\n      while")),
    ("Q12-block-comments-kept", both("    if (ch === '/' && next === '*') {", "    if (false) {")),
    ("Q13-no-overlapping-tokens", both("    re.lastIndex = m.index + 1;\n", "")),
    ("Q14-first-keyword-line-removed",
     both("  'await', 'case', 'delete', 'do', 'else', 'extends', 'in', 'instanceof',\n", "")),
    ("Q15-no-postfix-branch", both("    if ((ch === '+' || ch === '-') && next === ch) {", "    if (false) {")),
    ("Q16-regex-after-template-end", both("        i += 1;\n        regexAllowed = false;\n        return;", "        i += 1;\n        regexAllowed = true;\n        return;")),
    ("Q17-string-end-regex-allowed", both("      i = j;\n      regexAllowed = false;\n      continue;\n    }\n    if (ch === '`')",
                                          "      i = j;\n      regexAllowed = true;\n      continue;\n    }\n    if (ch === '`')")),
    ("Q18-afterDot-never-set", both("    afterDot = ch === '.' && next !== '.' && source[i - 2] !== '.';", "    afterDot = false;")),
    ("Q19-api-rule-constant-drops-argon2-browser",
     [(f"{API}/tests/helpers/server-derivation-rules.ts", "'argon2-browser', ", "")]),
]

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
log(f"  => {'GREEN' if ok else 'RED'}")
tally = {"KILLED": 0, "SURVIVED": 0, "INVALID": 0}
for mid, edits in MUTANTS:
    where = "api" if mid.startswith("Q19") else "both"
    log(f"== {mid} [{where}]")
    if not apply(edits):
        tally["INVALID"] += 1
        reset()
        continue
    ok, out = suite(where)
    for l in out:
        log(l)
    v = "SURVIVED" if ok else "KILLED"
    tally[v] += 1
    log(f"  => {v}")
    reset()
log(f"== tally {tally}")
_, st = sh(["git", "status", "--porcelain", "apps", "packages"], ROOT)
log(f"== final status: {len([l for l in st.splitlines() if l.strip()])} dirty paths")
open(OUT, "w", encoding="utf-8").write("\n".join(lines) + "\n")
