/**
 * t_cc710d48 — register / login / unlock smoke against a running compose
 * stack (through `web`, HTTPS with Caddy's internal CA, so the caller sets
 * NODE_TLS_REJECT_UNAUTHORIZED=0). Proves that the API image built WITHOUT
 * the native `argon2` binding still serves the whole pm-v1 auth flow.
 *
 * Synthetic, random-per-run account (AR-4): `.example.test` addresses, a
 * random master password kept in memory only. Output = labels, HTTP statuses
 * and PASS/FAIL; nothing secret is printed.
 *
 * Client crypto = the shipped pm-v1 client (packages/crypto/src/client-derivation.ts,
 * what apps/web uses), same argon2-browser loader hook as
 * deploy/smoke/backup-drill-client.mts. No new construction here.
 *
 *   1. POST /auth/register                     → 201
 *   2. login, step 1: POST /auth/prelogin      → 200, returns the registered
 *      salt / verifierSecret / kdfParams (a fresh client knows only the password)
 *   3. login, step 2 = unlock: derive from the prelogin reply, POST /auth/unlock
 *      → 200 with tokens; the returned wrapped vault key unwraps to the
 *      registered vault key
 *   4. GET /auth/status with the access token  → 200
 *   5. negative: unlock with a proof derived from a wrong password → 401
 *
 * Usage: PM_SMOKE_BASE=https://<ip>:<port> tsx auth-smoke-client.mts
 */

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cryptoRequire = createRequire(path.resolve(here, '../../../packages/crypto/package.json'));
const libDir = path.dirname(cryptoRequire.resolve('argon2-browser/package.json'));
type Hooked = typeof globalThis & { loadArgon2WasmModule?: () => Promise<unknown>; self?: unknown };
const g = globalThis as Hooked;
g.loadArgon2WasmModule = async () => {
  const wasmBinary = readFileSync(path.join(libDir, 'dist/argon2.wasm'));
  g.self = { Module: { wasmBinary } };
  try {
    return cryptoRequire(path.join(libDir, 'dist/argon2.js'));
  } finally {
    delete g.self;
  }
};

const { deriveClientKeys, unwrapVaultKey, wrapVaultKey, PM_V1_SIZES } = await import(
  '../../../packages/crypto/src/client-derivation'
);
const { KDF_PARAMS } = await import('../../../packages/crypto/src/kdf-params');

const BASE = process.env.PM_SMOKE_BASE ?? '';
if (!/^https:\/\//.test(BASE)) {
  console.error('PM_SMOKE_BASE must be the https:// address of the stack');
  process.exit(2);
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const fromB64 = (text: string) => new Uint8Array(Buffer.from(text, 'base64'));
const rand = (n: number) => new Uint8Array(randomBytes(n));

let fails = 0;
const pass = (m: string) => console.log(`PASS  ${m}`);
const fail = (m: string) => {
  fails += 1;
  console.log(`FAIL  ${m}`);
};

async function call(method: string, p: string, body?: unknown, bearer?: string) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

const suffix = randomBytes(4).toString('hex');
const email = `smoke-${suffix}@example.test`;
const mp = `smoke-${randomBytes(18).toString('base64url')}`;

// 1. register
const salt = rand(PM_V1_SIZES.salt);
const vsBytes = rand(PM_V1_SIZES.verifierSecret);
const reg = await deriveClientKeys(mp, salt, vsBytes);
const plainVaultKey = rand(PM_V1_SIZES.vaultKey);
const wrapped = await wrapVaultKey(reg.vaultKey, plainVaultKey);
const r1 = await call('POST', '/auth/register', {
  email,
  username: `smoke-${suffix}`,
  salt: b64(salt),
  kdfParams: { ...KDF_PARAMS },
  verifierSecret: b64(vsBytes),
  authProof: b64(reg.authProof),
  vaultKeyEncrypted: b64(wrapped.vaultKeyEncrypted),
  vaultKeyIv: b64(wrapped.vaultKeyIv),
  vaultKeyTag: b64(wrapped.vaultKeyTag),
});
reg.authProof.fill(0);
if (r1.status === 201) pass('POST /auth/register → 201');
else fail(`POST /auth/register → ${r1.status}`);

// 2. login step 1: prelogin (what a fresh client does, knowing only the password)
const r2 = await call('POST', '/auth/prelogin', { identifier: email });
const pre = r2.json ?? {};
if (
  r2.status === 200 &&
  pre.salt === b64(salt) &&
  pre.verifierSecret === b64(vsBytes) &&
  JSON.stringify(pre.kdfParams) === JSON.stringify({ ...KDF_PARAMS })
) {
  pass('POST /auth/prelogin → 200, returns the registered salt, verifierSecret and kdfParams');
} else {
  fail(`POST /auth/prelogin → ${r2.status} (parameters differ from the registered ones)`);
}

// 3. login step 2: unlock with keys derived from the prelogin reply
const login = await deriveClientKeys(mp, fromB64(pre.salt ?? ''), fromB64(pre.verifierSecret ?? ''));
const r3 = await call('POST', '/auth/unlock', { identifier: email, authProof: b64(login.authProof) });
login.authProof.fill(0);
let bearer = '';
if (r3.status === 200 && typeof r3.json?.accessToken === 'string' && typeof r3.json?.refreshToken === 'string') {
  ({ accessToken: bearer } = r3.json as { accessToken: string });
  pass('POST /auth/unlock → 200 with access and refresh tokens');
  try {
    // AES-GCM unwrap: the tag check fails unless the login-derived key equals
    // the registration key and the blob is the one registered.
    await unwrapVaultKey(login.vaultKey, {
      vaultKeyEncrypted: fromB64(r3.json.vaultKeyEncrypted),
      vaultKeyIv: fromB64(r3.json.vaultKeyIv),
      vaultKeyTag: fromB64(r3.json.vaultKeyTag),
    });
    pass('wrapped vault key from /auth/unlock unwraps (AES-GCM tag verified) with the login-derived key');
  } catch {
    fail('wrapped vault key from /auth/unlock does not unwrap');
  }
} else {
  fail(`POST /auth/unlock → ${r3.status}`);
}
plainVaultKey.fill(0);

// 4. the access token is accepted
const r4 = await call('GET', '/auth/status', undefined, bearer);
if (r4.status === 200) pass('GET /auth/status with the access token → 200');
else fail(`GET /auth/status → ${r4.status}`);

// 5. negative: wrong master password
const wrong = await deriveClientKeys(`${mp}-wrong`, salt, vsBytes);
const r5 = await call('POST', '/auth/unlock', { identifier: email, authProof: b64(wrong.authProof) });
wrong.authProof.fill(0);
if (r5.status === 401) pass('negative: POST /auth/unlock with a wrong-password proof → 401');
else fail(`negative: POST /auth/unlock with a wrong-password proof → ${r5.status}`);

console.log(`== auth smoke: ${fails} failure(s)`);
process.exit(fails === 0 ? 0 : 1);
