#!/usr/bin/env python3
"""QA t_2d3834a5 mutation probes on the merged tree (origin/master + PR #185).

Each mutant replaces exactly one snippet (asserted), runs the focused unit files
and the pm-v1 integration file, records pass/fail counts, then restores the file
byte-for-byte. Synthetic data only; no secrets.
"""
import hashlib, os, re, subprocess, sys, json, time

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "rv")
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")
os.makedirs(OUT, exist_ok=True)

PMV1 = "apps/web/src/auth/pmV1.ts"
SP = "apps/web/src/auth/SessionProvider.tsx"
MPF = "apps/web/src/auth/MasterPasswordForm.tsx"
API = "apps/web/src/auth/api.ts"

UNIT = [
    "src/auth/pmV1.test.ts",
    "src/auth/MasterPasswordForm.test.tsx",
    "src/pages/RegisterPage.test.tsx",
    "src/pages/LoginPage.test.tsx",
    "src/pages/UnlockPage.test.tsx",
    "src/auth/sessionExtend.test.tsx",
    "src/auth/sessionRejection.test.tsx",
    "src/auth/RequireAuth.test.tsx",
    "src/components/layout/Header.test.tsx",
]
INTEG = "tests/integration/web/pm-v1-register-unlock.integration.test.tsx"

MUTANTS = [
    ("M01-register-body-adds-masterPassword", PMV1,
     "      username: input.username,\n      salt: toBase64(salt),",
     "      username: input.username,\n      masterPassword: input.masterPassword,\n      salt: toBase64(salt),"),
    ("M02-no-zeroing-of-plaintext-vault-key", PMV1,
     "      plaintextVaultKey.fill(0)", "      void plaintextVaultKey"),
    ("M03-salt-not-from-csprng", PMV1,
     "  const salt = randomBytes(PM_V1_SIZES.salt)", "  const salt = new Uint8Array(PM_V1_SIZES.salt)"),
    ("M04-verifierSecret-not-from-csprng", PMV1,
     "  const verifierSecret = randomBytes(PM_V1_SIZES.verifierSecret)",
     "  const verifierSecret = new Uint8Array(PM_V1_SIZES.verifierSecret).fill(7)"),
    ("M05-unlock-body-adds-password", PMV1,
     "JSON.stringify({ identifier, authProof: toBase64(keys.authProof) })",
     "JSON.stringify({ identifier, authProof: toBase64(keys.authProof), password: masterPassword })"),
    ("M06-no-deriving-phase", PMV1,
     "  if (!onPhase) return\n  onPhase(phase)", "  if (!onPhase || phase === 'deriving') return\n  onPhase(phase)"),
    ("M07-prelogin-kdf-check-removed", PMV1,
     "  if (!sameKdfParams(params.kdfParams)) throw", "  if (false) throw"),
    ("M08-unlock-authProof-not-zeroed", PMV1,
     "    keys.authProof.fill(0)\n  }\n  const res", "    void keys.authProof\n  }\n  const res"),
    ("M09-clear-keeps-vault-key", SP,
     "    setState(EMPTY_SESSION)", "    setState((s) => ({ ...EMPTY_SESSION, vaultKey: s.vaultKey }))"),
    ("M10-login-ignores-vault-key", SP,
     "        vaultKey: vaultKey ?? prev.vaultKey,", "        vaultKey: prev.vaultKey,"),
    ("M11-refresh-drops-vault-key", SP,
     "        vaultKey: vaultKey ?? prev.vaultKey,", "        vaultKey: vaultKey ?? null,"),
    ("M12-login-writes-sessionStorage", SP,
     "      refreshTokenRef.current = refreshToken\n      setState((prev)",
     "      refreshTokenRef.current = refreshToken\n      sessionStorage.setItem('pm-session', 'x')\n      setState((prev)"),
    ("M13-login-opens-indexedDB", SP,
     "      refreshTokenRef.current = refreshToken\n      setState((prev)",
     "      refreshTokenRef.current = refreshToken\n      globalThis.indexedDB?.open('pm-vault')\n      setState((prev)"),
    ("M14-signOut-only-navigates", SP,
     "  const signOut = useCallback(() => endSession('/login'), [endSession])",
     "  const signOut = useCallback(async () => { await navigate('/login', { replace: true }) }, [navigate])"),
    ("M15-401-shows-server-text", MPF,
     "          setError(AUTH_MESSAGES.invalid)", "          setError('Invalid credentials')"),
    ("M16-lock-sends-json-content-type", API,
     "    headers: {\n      Authorization: 'Bearer ' + accessToken,",
     "    headers: {\n      'Content-Type': 'application/json',\n      Authorization: 'Bearer ' + accessToken,"),
    ("M17-deriving-status-hidden-in-form", MPF,
     "        {isDeriving ? (\n          <p className={`${p}-deriving`}",
     "        {false ? (\n          <p className={`${p}-deriving`}"),
]

def sh(cmd, cwd):
    p = subprocess.run(cmd, cwd=cwd, shell=True, capture_output=True, text=True)
    return p.returncode, p.stdout + p.stderr

ANSI = re.compile(r"\x1b\[[0-9;]*m")

def summary(text):
    text = ANSI.sub("", text)
    files = re.findall(r"Test Files\s+(.*)", text)
    tests = re.findall(r"Tests\s+(\d.*)", text)
    failed = sorted(set(re.findall(r"FAIL\s+(\S+\.test\.tsx?)", text)))
    timeouts = len(re.findall(r"timed out", text))
    return {"files": files[-1].strip() if files else None, "tests": tests[-1].strip() if tests else None,
            "failed_files": failed, "timeouts": timeouts}

def run_suites(tag):
    rc_u, out_u = sh("pnpm exec vitest run " + " ".join(UNIT), os.path.join(ROOT, "apps/web"))
    rc_i, out_i = sh("pnpm exec vitest run --config tests/integration/web/vitest.config.ts " + INTEG, ROOT)
    with open(os.path.join(OUT, f"mut-{tag}.txt"), "w") as f:
        f.write(ANSI.sub("", f"## unit rc={rc_u}\n{out_u}\n## integration rc={rc_i}\n{out_i}\n"))
    return {"unit_rc": rc_u, "unit": summary(out_u), "integ_rc": rc_i, "integ": summary(out_i)}

def main():
    only = sys.argv[1:]
    results = []
    st = sh("git status --porcelain", ROOT)[1]
    assert st.strip() == "", "tree not clean before mutation: " + st
    if not only or "control" in only:
        r = run_suites("M00-control")
        r["id"] = "M00-control"
        results.append(r); print(json.dumps(r))
    for mid, path, old, new in MUTANTS:
        if only and mid.split("-")[0] not in only:
            continue
        full = os.path.join(ROOT, path)
        orig = open(full, "rb").read()
        src = orig.decode()
        n = src.count(old)
        assert n == 1, f"{mid}: expected 1 match, got {n}"
        open(full, "w").write(src.replace(old, new))
        try:
            r = run_suites(mid)
        finally:
            open(full, "wb").write(orig)
        assert hashlib.sha256(open(full, "rb").read()).digest() == hashlib.sha256(orig).digest()
        r["id"] = mid
        r["killed"] = r["unit_rc"] != 0 or r["integ_rc"] != 0
        results.append(r); print(json.dumps(r), flush=True)
    st = sh("git status --porcelain", ROOT)[1]
    assert st.strip() == "", "tree not clean after mutation: " + st
    name = "mutation-results.json" if not only else "mutation-results-" + "-".join(only) + ".json"
    json.dump(results, open(os.path.join(OUT, name), "w"), indent=1)
    print("tree clean after mutation run")

main()
