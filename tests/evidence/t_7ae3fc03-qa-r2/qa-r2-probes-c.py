#!/usr/bin/env python3
"""qa round-2 probe R6/R7: prettier-formatted, tsc-valid private-name shapes.
Usage: python3 qa-r2-probes-b.py <repo-root> <abs-out-file>"""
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

R6 = """
export class QaR6 {
  #in = 4;
  m(f: (a: string, b: string) => number) {
    const h = this.#in / 2 + f("/", "src/*");
    return [h, import("argon2")];
  }
}
/** end of qa probe */
"""
R7 = """
export class QaR7 {
  #delete = 4;
  m(f: (a: string, b: string) => number) {
    const h = this.#delete / 2 + f('/', 'https://x.test');
    return [h, import("argon2")];
  }
}
"""
R7b = """
export class QaR7b {
  #delete = 4;
  m(f: (a: string, b: string) => number) {
    const h = this.#delete / 2 + f('/', 'https://x.test'); const k = import("argon2");
    return [h, k];
  }
}
"""
PROBES = [
  ("R6 prettier-stable: this.#in / 2 then '/' and 'src/*' on the line, import on the NEXT line", R6, ("this.#in / 2", "this.#in * 2")),
  ("R7 prettier-stable control shape: '//' string (line-only drop), import on the next line", R7, ("this.#delete / 2", "this.#delete * 2")),
  ("R7b same line (not prettier-stable)", R7b, ("this.#delete / 2", "this.#delete * 2")),
]

def restore():
    sh(["git", "checkout", "-q", "--", "packages/crypto/src/aead.ts"], ROOT)
    _, st = sh(["git", "status", "--porcelain"], ROOT)
    assert st.strip() == "", st

def run(label, text):
    restore()
    open(AEAD, "a", encoding="utf-8").write(text)
    rc_p, p = sh(["npx", "prettier", "--check", "src/aead.ts"], PKG)
    rc_t, t = sh(["npx", "tsc", "--noEmit", "-p", "."], PKG)
    rc_v, v = sh(["npx", "vitest", "run", "tests/server-barrel-surface.test.ts"], PKG)
    guard_fail = bool(re.search(r"×.*no src/ file imports the native argon2", v))
    summ = [l.strip() for l in v.splitlines() if re.match(r"^\s+Tests\s", l)]
    log(f"  [{label}] prettier --check rc={rc_p} | tsc rc={rc_t} | vitest rc={rc_v} {summ[:1]} | src guard: {'CAUGHT' if guard_fail else 'HIDDEN (guard green)'}")
    if rc_p != 0:
        log("      prettier: " + " / ".join(l.strip() for l in p.splitlines()[-2:]))

_, head = sh(["git", "rev-parse", "HEAD"], ROOT)
log(f"HEAD {head.strip()}")
restore()
rc_p, p = sh(["npx", "prettier", "--check", "src/aead.ts"], PKG)
log(f"baseline: prettier --check src/aead.ts rc={rc_p}")
for name, text, (old, new) in PROBES:
    log(f"== {name}")
    for l in text.strip("\n").splitlines():
        log("  | " + l)
    run("probe  ", text)
    assert text.count(old) == 1
    run("control", text.replace(old, new))
restore()
log("== done; tree clean")
open(OUT, "w", encoding="utf-8").write("\n".join(lines) + "\n")
