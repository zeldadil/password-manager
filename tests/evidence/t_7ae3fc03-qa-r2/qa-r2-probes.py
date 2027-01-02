#!/usr/bin/env python3
"""qa round-2 probes for t_7ae3fc03 / PR #315: real src injection into
packages/crypto/src/aead.ts, then tsc (is the shape valid TypeScript?) and the
real src guard (server-barrel-surface.test.ts). Each probe has a control variant
that differs only at the token the lexer misreads; the control must be CAUGHT.
Usage: python3 qa-r2-probes.py <repo-root> <abs-out-file>"""
import re, subprocess, sys

ROOT, OUT = sys.argv[1], sys.argv[2]
PKG = f"{ROOT}/packages/crypto"
AEAD = f"{PKG}/src/aead.ts"
ANSI = re.compile(r"\x1b\[[0-9;]*m")
lines = []

def log(s=""):
    print(s, flush=True); lines.append(s)

def sh(cmd, cwd):
    p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)
    return p.returncode, ANSI.sub("", p.stdout + p.stderr)

PROBES = [
  ("R1 private name #in + division", 
   "\nexport class QaR1 { #in = 4; m() { const h = this.#in / 2; const p = 'a/b'; const u = 'https://x.test'; return [h, p, u, import('argon2')]; } }\n",
   ("this.#in / 2", "this.#in * 2")),
  ("R1b private name #return + division",
   "\nexport class QaR1b { #return = 4; m() { const h = this.#return / 2; const p = 'a/b'; const u = 'https://x.test'; return [h, p, u, import('argon2')]; } }\n",
   ("this.#return / 2", "this.#return * 2")),
  ("R2 continue + ASI + regex statement",
   "\nexport function qaR2(xs: string[]) {\n  for (const s of xs) {\n    if (s === '') continue\n    /[//]/.test(s); void import('argon2')\n  }\n}\n",
   ("continue\n", "continue;\n")),
  ("R2b break + ASI + regex statement",
   "\nexport function qaR2b(k: number, s: string) {\n  switch (k) {\n    case 1: break\n    /[//]/.test(s); void import('argon2')\n  }\n}\n",
   ("break\n", "break;\n")),
  ("R3 type annotation + ASI + regex statement",
   "\nexport function qaR3(s: string) {\n  let n: number\n  /[//]/.test(s); n = 1; void import('argon2'); return n\n}\n",
   ("let n: number\n", "let n: number;\n")),
  ("R4 number with trailing dot + division",
   "\nexport const qaR4 = 1. / 2; const qaP4 = 'a/b'; const qaU4 = 'https://x.test'; void qaP4; void qaU4; void import('argon2');\n",
   ("1. / 2", "1 / 2")),
  ("R5 ts-expect-error + object literal division (documented shape)",
   "\n// @ts-expect-error arithmetic on an object type\nexport const qaR5 = {} / 2; const qaP5 = 'a/b'; const qaU5 = 'https://x.test'; void qaP5; void qaU5; void import('argon2');\n",
   ("{} / 2", "[] .length / 2")),
]

def restore():
    sh(["git", "checkout", "-q", "--", "packages/crypto/src/aead.ts"], ROOT)
    _, st = sh(["git", "status", "--porcelain"], ROOT)
    assert st.strip() == "", st

def run(label, text):
    restore()
    open(AEAD, "a", encoding="utf-8").write(text)
    rc_t, t = sh(["npx", "tsc", "--noEmit", "-p", "."], PKG)
    terr = [l for l in t.splitlines() if "error" in l]
    rc_v, v = sh(["npx", "vitest", "run", "tests/server-barrel-surface.test.ts"], PKG)
    guard_fail = bool(re.search(r"×.*no src/ file imports the native argon2", v))
    summ = [l.strip() for l in v.splitlines() if re.match(r"^\s+Tests\s", l)]
    verdict = "CAUGHT" if guard_fail else "HIDDEN (guard green)"
    log(f"  [{label}] tsc rc={rc_t} errors={len(terr)} | vitest rc={rc_v} {summ[:1]} | src guard: {verdict}")
    for l in terr[:4]:
        log(f"      tsc: {l.strip()}")
    return guard_fail, rc_t

_, head = sh(["git", "rev-parse", "HEAD"], ROOT)
log(f"HEAD {head.strip()}")
_, hs = sh(["sha256sum", "packages/crypto/tests/helpers/module-specifier-scan.ts", "apps/services/api/tests/helpers/module-specifier-scan.ts"], ROOT)
log(hs.strip())
log("== baseline (no probe)")
restore()
rc_t, t = sh(["npx", "tsc", "--noEmit", "-p", "."], PKG)
rc_v, v = sh(["npx", "vitest", "run", "tests/server-barrel-surface.test.ts"], PKG)
log(f"  tsc rc={rc_t}; vitest rc={rc_v} {[l.strip() for l in v.splitlines() if re.match(r'^\s+Tests\s', l)][:1]}")
for name, text, (old, new) in PROBES:
    log(f"== {name}")
    log("  probe: " + text.strip().replace("\n", " \u23ce "))
    run("probe  ", text)
    assert text.count(old) == 1, (name, old)
    run("control", text.replace(old, new))
restore()
log("== done; tree clean")
open(OUT, "w", encoding="utf-8").write("\n".join(lines) + "\n")
