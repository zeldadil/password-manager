#!/usr/bin/env python3
"""QA mutation check for t_7a8b2791 (PR #174). Each mutant edits client-derivation.ts,
runs tests/client-derivation.test.ts, records killed/survived + failing test names, restores."""
import re, subprocess, sys, pathlib

REPO = pathlib.Path(sys.argv[1])
SRC = REPO / "packages/crypto/src/client-derivation.ts"
ORIG = SRC.read_text()

M = [
 ("M01 drop NFC", "masterPassword.normalize('NFC')", "masterPassword"),
 ("M02 swap info strings in derivation",
  "hkdfParams(salt, encoder.encode(PM_V1_INFO_VAULT_ENCRYPTION_KEY))", "hkdfParams(salt, encoder.encode(PM_V1_INFO_AUTH_VERIFIER))"),
 ("M03 HKDF salt empty in deriveClientKeys (vault key only)",
  "hkdfParams(salt, encoder.encode(PM_V1_INFO_VAULT_ENCRYPTION_KEY))", "hkdfParams(new Uint8Array(0), encoder.encode(PM_V1_INFO_VAULT_ENCRYPTION_KEY))"),
 ("M04 HKDF salt empty for auth key only",
  "hkdfParams(salt, encoder.encode(PM_V1_INFO_AUTH_VERIFIER))", "hkdfParams(new Uint8Array(0), encoder.encode(PM_V1_INFO_AUTH_VERIFIER))"),
 ("M05 HMAC key length default (512)", "{ name: 'HMAC', hash: 'SHA-256', length: 256 }", "{ name: 'HMAC', hash: 'SHA-256' }"),
 ("M06 authProof over salt not verifierSecret", "copyBytes(verifierSecret)));", "copyBytes(salt)));"),
 ("M07 Argon2i instead of Argon2id", "type: argon2.ArgonType.Argon2id", "type: argon2.ArgonType.Argon2i"),
 ("M08 iterations-1", "time: KDF_PARAMS.iterations,", "time: KDF_PARAMS.iterations - 1,"),
 ("M09 fixed zero IV", "globalThis.crypto.getRandomValues(new Uint8Array(PM_V1_SIZES.vaultKeyIv))", "new Uint8Array(PM_V1_SIZES.vaultKeyIv)"),
 ("M10 unwrapped key extractable", "      false,\n      ['encrypt', 'decrypt'],", "      true,\n      ['encrypt', 'decrypt'],"),
 ("M11 vaultKey extractable", "      false,\n      ['encrypt', 'unwrapKey'],", "      true,\n      ['encrypt', 'unwrapKey'],"),
 ("M12 leak authVerifierKey in result", "return { vaultKey, authProof };", "return { vaultKey, authProof, authVerifierKey } as ClientKeys;"),
 ("M13 AAD added on both sides",
  "{ name: 'AES-GCM', iv, tagLength: GCM_TAG_BITS }", "{ name: 'AES-GCM', iv, tagLength: GCM_TAG_BITS, additionalData: new Uint8Array([1]) }"),
 ("M14 unwrap error leaks cause", "throw new Error('pm-v1: vault key unwrap failed');", "throw new Error('pm-v1: vault key unwrap failed: ' + String(e));"),
 ("M15 no password zeroing", "passwordBytes.fill(0);", ""),
 ("M16 unwrap ignores tag size check", "requireBytes('vaultKeyTag', wrapped.vaultKeyTag, PM_V1_SIZES.vaultKeyTag);", ""),
 ("M17 HKDF info swapped for auth key",
  "hkdfParams(salt, encoder.encode(PM_V1_INFO_AUTH_VERIFIER))", "hkdfParams(salt, encoder.encode(PM_V1_INFO_VAULT_ENCRYPTION_KEY))"),
 ("M18 NFKC instead of NFC", "masterPassword.normalize('NFC')", "masterPassword.normalize('NFKC')"),
 ("M19 NFKD then NFC", "masterPassword.normalize('NFC')", "masterPassword.normalize('NFKD').normalize('NFC')"),
 ("M20 NFD instead of NFC", "masterPassword.normalize('NFC')", "masterPassword.normalize('NFD')"),
 ("M21 unwrap error carries cause", "PLACEHOLDER", "PLACEHOLDER"),
 ("M22 drop IKM-copy wipe", "    raw.fill(0);", ""),
]

def run():
    p = subprocess.run(["pnpm", "exec", "vitest", "run", "tests/client-derivation.test.ts"],
                       cwd=REPO / "packages/crypto", capture_output=True, text=True, timeout=900)
    out = re.sub(r"\x1b\[[0-9;]*m", "", p.stdout + p.stderr)
    fails = sorted(set(re.findall(r"FAIL\s+tests/client-derivation\.test\.ts > (.+)", out)))
    summ = [l.strip() for l in out.splitlines() if l.strip().startswith("Tests ")]
    timeouts = "timed out" in out
    return p.returncode, fails, summ, timeouts

try:
    rc, f, s, t = run()
    print(f"CONTROL rc={rc} {s} timeouts={t}")
    for name, old, new in M:
        if name.startswith("M14"):
            src = ORIG.replace("  } catch {\n    throw new Error('pm-v1: vault key unwrap failed');",
                               "  } catch (e) {\n    throw new Error('pm-v1: vault key unwrap failed: ' + String(e));")
            assert src != ORIG, name
        elif name.startswith("M21"):
            src = ORIG.replace("  } catch {\n    throw new Error('pm-v1: vault key unwrap failed');",
                               "  } catch (e) {\n    throw new Error('pm-v1: vault key unwrap failed', { cause: e });")
            assert src != ORIG, name
        else:
            assert ORIG.count(old) >= 1, f"{name}: pattern not found"
            src = ORIG.replace(old, new, 1) if not name.startswith("M13") else ORIG.replace(old, new)
        SRC.write_text(src)
        rc, f, s, t = run()
        verdict = "KILLED" if rc != 0 else "SURVIVED"
        print(f"{name}: {verdict} rc={rc} {s} timeouts={t}")
        for x in f:
            print(f"    fail: {x}")
finally:
    SRC.write_text(ORIG)
