#!/usr/bin/env python3
"""QA mutation probes for PR #178 (t_d3d7ac3d). Each mutant: exactly-one-match
replace in a src file, run the register specs, record pass/fail + failing test
names, restore the original bytes. Run from apps/services/api."""
import re, subprocess, sys, pathlib, hashlib

API = pathlib.Path.cwd()
REG = 'src/auth/register.ts'
BODY = 'src/auth/register-body.ts'

M = [
 ('M01 kdf !== -> != (type coercion)', BODY, "if (kdfParams[key] !== want)", "if (kdfParams[key] != want)"),
 ('M02 kdf: drop extra-key loop', BODY, "if (!Object.prototype.hasOwnProperty.call(expected, key)) {\n      return { field: `/kdfParams/${key}`, message: 'is not a KDF_PARAMS field' };", "if (false) {\n      return { field: `/kdfParams/${key}`, message: 'is not a KDF_PARAMS field' };"),
 ('M03 base64: drop canonical round-trip', BODY, "if (decoded.toString('base64') !== value) return null;", ""),
 ('M04 base64: padding optional', BODY, "(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/", "(?:[A-Za-z0-9+/]{2}(?:==)?|[A-Za-z0-9+/]{3}=?)?$/"),
 ('M05 base64: url-safe alphabet allowed', BODY, "const STRICT_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;", "const STRICT_BASE64 = /^(?:[A-Za-z0-9+/_-]{4})*(?:[A-Za-z0-9+/_-]{2}==|[A-Za-z0-9+/_-]{3}=)?$/;"),
 ('M06 size check: < instead of !==', BODY, "if (bytes.length !== REGISTER_SIZES[field])", "if (bytes.length < REGISTER_SIZES[field])"),
 ('M07 vaultKeyEncrypted size 48', BODY, "vaultKeyEncrypted: 32,", "vaultKeyEncrypted: 48,"),
 ('M08 forbidden list empty + unknown-field loop off', BODY, "if (!ALLOWED_REGISTER_FIELDS.includes(key)) {", "if (false) {"),
 ('M09 password not forbidden, allowed instead', BODY, "  'email',\n  'username',\n  'kdfParams',\n  ...BINARY_FIELDS,", "  'email',\n  'username',\n  'kdfParams',\n  'password',\n  'masterPassword',\n  ...BINARY_FIELDS,"),
 ('M10 serverSalt 16 bytes', REG, "export const SERVER_SALT_BYTES = 32;", "export const SERVER_SALT_BYTES = 16;"),
 ('M11 serverSalt constant (not CSPRNG)', REG, "const serverSalt = randomBytes(SERVER_SALT_BYTES);", "const serverSalt = Buffer.alloc(SERVER_SALT_BYTES, 7);"),
 ('M12 HMAC key/message swapped', REG, "createHmac('sha256', serverSalt).update(input.authProof)", "createHmac('sha256', input.authProof).update(serverSalt)"),
 ('M13 HMAC-SHA512 truncated', REG, "createHmac('sha256', serverSalt).update(input.authProof).digest();", "createHmac('sha512', serverSalt).update(input.authProof).digest().subarray(0, 32);"),
 ('M14 store authProof as verifierHash', REG, "              verifierHash,\n", "              verifierHash: Buffer.from(input.authProof),\n"),
 ('M15 store authProof in verifierSecret', REG, "              verifierSecret,\n              serverSalt,", "              verifierSecret: Buffer.concat([verifierSecret, input.authProof]),\n              serverSalt,"),
 ('M16 log the raw body before discard', REG, "      const serverSalt = randomBytes(SERVER_SALT_BYTES);", "      request.log.info({ body: request.body }, 'register body');\n      const serverSalt = randomBytes(SERVER_SALT_BYTES);"),
 ('M17 console.debug authProof hex', REG, "      input.authProof.fill(0);", "      console.debug('proof', input.authProof.toString('hex'));\n      input.authProof.fill(0);"),
 ('M18 log body in preValidation (400 path)', REG, "        const body = request.body;\n", "        const body = request.body;\n        request.log.debug({ body }, 'prevalidation');\n"),
 ('M19 drop delete request.body.authProof', REG, "      delete (request.body as Partial<RegisterBody>).authProof;\n", ""),
 ('M20 reply leaks serverSalt + schema open', REG, "            additionalProperties: false,\n", "            additionalProperties: true,\n"),
 ('M20b reply adds verifierHash (schema kept)', REG, "send({ id, email, username, kdfParams: { ...KDF_PARAMS } })", "send({ id, email, username, kdfParams: { ...KDF_PARAMS }, verifierHash: verifierHash.toString('base64') } as never)"),
 ('M21 no unique-violation catch', REG, "        if (isUniqueViolation(err)) {", "        if (false) {"),
 ('M22 no email lowercase', REG, "const email = input.email.toLowerCase();", "const email = input.email;"),
 ('M23 no username pre-check', REG, "      if (existingUsername) return conflict(reply, 'This username is already taken');", ""),
 ('M24 no vault insert', REG, "          tx.insert(vaults)", "          if (false) tx.insert(vaults)"),
 ('M25 kdfParams stored from client', REG, "              kdfParams: JSON.stringify(KDF_PARAMS),", "              kdfParams: JSON.stringify({ ...KDF_PARAMS, memory: 1 }),"),
 ('M26 username length 3..64', BODY, "username.length > 32", "username.length > 64"),
]

only = set(sys.argv[1:])
for name, f, old, new in M:
    if only and name.split()[0] not in only:
        continue
    p = API / f
    orig = p.read_bytes()
    txt = orig.decode()
    n = txt.count(old)
    if n != 1:
        print(f'{name}: SKIP (match count {n})'); continue
    p.write_text(txt.replace(old, new))
    try:
        r = subprocess.run(['npx', 'vitest', 'run', 'tests/auth/register.test.ts', 'tests/auth/register-body.unit.test.ts'],
                           capture_output=True, text=True, timeout=300)
        out = re.sub(r'\x1b\[[0-9;]*m', '', r.stdout + r.stderr)
        fails = sorted(set(re.findall(r'(?:FAIL|×)\s+(.+?)(?:\s+\d+ms)?$', out, re.M)))
        timeouts = 'timed out' in out
        summ = re.findall(r'Tests\s+(.+)', out)
        verdict = 'KILLED' if r.returncode != 0 else 'SURVIVED'
        print(f'{name}: {verdict} rc={r.returncode} {summ[-1] if summ else ""}{" TIMEOUT-SEEN" if timeouts else ""}')
        for fl in fails[:4]:
            print(f'    - {fl[:150]}')
    finally:
        p.write_bytes(orig)
        assert hashlib.sha256(p.read_bytes()).digest() == hashlib.sha256(orig).digest()
st = subprocess.run(['git', 'status', '--porcelain', '--', 'src'], capture_output=True, text=True).stdout
print('git status src after restore:', repr(st))
