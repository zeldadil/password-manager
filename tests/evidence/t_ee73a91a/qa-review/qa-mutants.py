#!/usr/bin/env python3
"""QA reviewer mutants for t_ee73a91a (PR #182) -- behaviours not covered by the
implementer's mutants.sh. Each mutant: exact-one-match replacement(s), run the
suites, restore byte-exact, classify. Run from apps/services/api."""
import subprocess, sys, shutil, pathlib, re, hashlib

U = pathlib.Path("src/auth/unlock.ts")
B = pathlib.Path("src/auth/unlock-body.ts")
P = pathlib.Path("src/auth/prelogin.ts")
FILES = [U, B, P]
ORIG = {f: f.read_bytes() for f in FILES}
SUITES = ["tests/auth/unlock.test.ts", "tests/auth/wrong-password.test.ts",
          "tests/auth/unlock-security.test.ts", "tests/auth/unlock-body.unit.test.ts"]
PRELOGIN = ["tests/auth/prelogin.test.ts"]

def restore():
    for f, b in ORIG.items():
        f.write_bytes(b)

MUTANTS = [
  ("Q1 HMAC sha512 instead of sha256", [(U, "createHmac('sha256', serverSalt)", "createHmac('sha512', serverSalt)")], SUITES),
  ("Q2 HMAC key/message swapped", [(U, "createHmac('sha256', serverSalt).update(authProof)", "createHmac('sha256', authProof).update(serverSalt)")], SUITES),
  ("Q3 authProof not zeroed after HMAC", [(U, "digest();\n    authProof.fill(0);", "digest();")], SUITES),
  ("Q4 wire authProof not deleted from request.body", [(U, "delete (request.body as Partial<UnlockBody>).authProof;", "")], SUITES),
  ("Q5 lookup: no email precedence (rows[0])", [(P, "return rows.find((row) => row.email === identifier) ?? rows[0];", "return rows[0];")], SUITES + PRELOGIN),
  ("Q6 lockout boundary > -> >= (locked at exactly locked_until)", [(U, "if (user && lockedUntilMs > nowMs) {", "if (user && lockedUntilMs >= nowMs) {")], SUITES),
  ("Q7a 200 response: schema stripping only (add serverSalt to body)", [(U, "        vaultKeyTag: b64(outcome.vaultKeyTag),\n      });", "        vaultKeyTag: b64(outcome.vaultKeyTag),\n        serverSalt: 'AAAA',\n      } as never);")], SUITES),
  ("Q7b 200 response: no response schema AND extra serverSalt field", [
      (U, "        vaultKeyTag: b64(outcome.vaultKeyTag),\n      });", "        vaultKeyTag: b64(outcome.vaultKeyTag),\n        serverSalt: 'AAAA',\n      } as never);"),
      (U, "          200: {\n            type: 'object',", "          299: {\n            type: 'object',")], SUITES),
  ("Q8 C8 regression: server imports unlockVaultKey again", [(U, "import { db } from '../db';", "import { db } from '../db';\nimport { unlockVaultKey } from '@password-manager/crypto';\nvoid unlockVaultKey;")], SUITES),
  ("Q9 C8 regression: argon2 binding imported", [(U, "import { db } from '../db';", "import { db } from '../db';\nimport * as a2 from 'argon2';\nvoid a2;")], SUITES),
  ("Q10 identifier max length not enforced", [(B, "if (identifier.length === 0 || identifier.length > MAX_IDENTIFIER_LENGTH) {", "if (identifier.length === 0) {")], SUITES),
  ("Q11 expired lockout: counter reset dropped AND lockedUntil kept on failure", [(U, "const lockoutExpired = lockedUntilMs > 0;", "const lockoutExpired = false;")], SUITES),
  ("Q12 unknown account counts nothing but still skips compare when locked-shape", [(U, "const equal = target.length === candidate.length && timingSafeEqual(candidate, target);", "const equal = user ? target.length === candidate.length && timingSafeEqual(candidate, target) : false;")], SUITES),
]

def run(cmd):
    r = subprocess.run(cmd, capture_output=True, text=True)
    return r.returncode, re.sub(r"\x1b\[[0-9;]*m", "", r.stdout + r.stderr)

results = []
for name, edits, suites in MUTANTS:
    restore()
    ok = True
    for f, old, new in edits:
        s = f.read_text()
        n = s.count(old)
        if n != 1:
            print(f"NOT-APPLIED  {name}  ({f}: {n} matches)"); ok = False; break
        f.write_text(s.replace(old, new))
    if not ok:
        results.append((name, "NOT-APPLIED")); continue
    rc, out = run(["npx", "vitest", "run", *suites])
    timeouts = "timed out" in out
    failed = [l.strip() for l in out.splitlines() if re.match(r"\s*(×|FAIL)\s", l)][:6]
    verdict = "KILLED" if rc != 0 else "SURVIVED"
    if rc != 0 and timeouts:
        verdict = "KILLED?(timeout-in-output)"
    print(f"{verdict:12} {name}")
    for l in failed:
        print(f"      {l[:160]}")
    results.append((name, verdict))
    sys.stdout.flush()

restore()
for f in FILES:
    same = f.read_bytes() == ORIG[f]
    print(("restored     " if same else "NOT RESTORED ") + str(f), hashlib.sha256(f.read_bytes()).hexdigest())
