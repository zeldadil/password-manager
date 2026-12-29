#!/usr/bin/env python3
"""QA independent mutation run for PR #186 (t_b3c518e5).

Each mutant replaces exactly ONE occurrence (asserted) in one file, runs the
full api vitest suite, restores the file byte-exact, and reports KILLED or
SURVIVED with the failing spec files and any 'timed out' lines.
Run from apps/services/api:  python3 qa-mutants.py [ids...]
"""
import subprocess, sys, re, pathlib, shutil, hashlib

CP = "src/auth/change-password.ts"
JWT = "src/auth/jwt.ts"
RF = "src/auth/refresh.ts"
MIG = "migrations/0004_be_opb6_token_gen.sql"

MUTANTS = [
    ("Q1", CP, "verifyAuthProofTx(tx, identifier, oldAuthProof, nowMs)",
     "verifyAuthProofTx(tx, identifier, oldAuthProof, nowMs + 16 * 60 * 1000)",
     "change-password ignores an active lockout (unlock unaffected)"),
    ("Q2", CP, "createHmac('sha256', serverSalt).update(newAuthProof)",
     "createHmac('sha256', user.serverSalt).update(newAuthProof)",
     "new verifier_hash keyed with the OLD server salt while the new salt is stored"),
    ("Q3", CP, "      delete body.oldAuthProof;\n", "",
     "wire copy of oldAuthProof kept on request.body"),
    ("Q4", RF, "generateRefreshToken(tokenGen)", "generateRefreshToken(0)",
     "refresh rotation issues refresh tokens with token_gen 0"),
    ("Q5", RF, "ACCESS_TOKEN_TTL_SEC, session.id, tokenGen)", "ACCESS_TOKEN_TTL_SEC, session.id, 0)",
     "refresh signs access tokens with token_gen 0"),
    ("Q6", JWT, "  if (typeof payload.jti !== 'string' || !payload.jti) throw new Error('AUTH_INVALID_TOKEN');\n", "",
     "verifyAccessToken accepts a token without jti"),
    ("Q7", CP, "      const result = validateChangePasswordBody(request.body);",
     "      request.log.info({ qaProbe: request.body }, 'qa-probe');\n      const result = validateChangePasswordBody(request.body);",
     "handler logs the raw body (proofs) before deleting them"),
    ("Q8", MIG, "integer DEFAULT 0 NOT NULL", "integer NOT NULL",
     "migration 0004 without DEFAULT 0"),
    ("Q9", RF, "if (tokenGen === null || refreshTokenGen(refreshToken) !== tokenGen)",
     "if (tokenGen === null || (refreshTokenGen(refreshToken) ?? tokenGen) !== tokenGen)",
     "refresh accepts a legacy refresh token with no token_gen prefix"),
    ("Q10", CP, "          tokenGen: sql`${users.tokenGen} + 1`,",
     "          tokenGen: sql`${users.tokenGen} + 0`,",
     "token_gen written but not incremented (+0)"),
    ("Q11", CP, "      if (!outcome.ok) return { ok: false } as const;",
     "      if (!outcome.ok) { tx.update(users).set({ failedAttempts: 0 }).where(eq(users.email, identifier)).run(); return { ok: false } as const; }",
     "a failed old proof on change-password resets the lockout counter (unlock unaffected)"),
]


def run(ids):
    out = []
    for mid, path, old, new, desc in MUTANTS:
        if ids and mid not in ids:
            continue
        p = pathlib.Path(path)
        orig = p.read_bytes()
        text = orig.decode()
        n = text.count(old)
        if n != 1:
            out.append(f"{mid} NOT-APPLIED (matches={n}) — {desc}")
            print(out[-1], flush=True)
            continue
        p.write_text(text.replace(old, new, 1))
        try:
            r = subprocess.run(["npx", "vitest", "run"], capture_output=True, text=True)
            log = re.sub(r"\x1b\[[0-9;]*m", "", r.stdout + r.stderr)
            failed_files = sorted(set(re.findall(r"FAIL\s+(tests/\S+\.ts)", log)))
            timeouts = len(re.findall(r"timed out", log))
            summ = [l.strip() for l in log.splitlines() if re.match(r"\s*Tests\s+\d", l)]
            verdict = "KILLED" if r.returncode != 0 else "SURVIVED"
            out.append(f"{mid} {verdict} — {desc} | rc={r.returncode} | {summ[-1] if summ else '?'} | timeouts={timeouts} | failing files: {', '.join(failed_files) or '-'}")
            print(out[-1], flush=True)
        finally:
            p.write_bytes(orig)
            assert hashlib.sha256(p.read_bytes()).digest() == hashlib.sha256(orig).digest()
    return out


if __name__ == "__main__":
    run(sys.argv[1:])
