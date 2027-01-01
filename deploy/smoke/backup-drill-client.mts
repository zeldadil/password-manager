/**
 * Test client of the ADR-015 restore drill (deploy/smoke/backup-restore-drill.sh,
 * t_41f1c1ec). Talks to the real stack through `web` (HTTPS, Caddy's internal
 * CA, hence NODE_TLS_REJECT_UNAUTHORIZED=0 set by the drill only).
 *
 * The account is synthetic and random per run (AR-4): a random master
 * password, reserved `.example.test` addresses, random entry secrets. Its
 * state (master password, salt, verifier secret, refresh token, entry ids and
 * secrets) lives in a mode-0600 JSON file inside the drill's temp directory,
 * deleted at the end. Nothing secret is printed: output lines carry labels,
 * HTTP statuses and PASS/FAIL only.
 *
 * Client crypto is the shipped pm-v1 client (packages/crypto/src/client-derivation.ts,
 * the module apps/web uses): Argon2id → HKDF → authProof, vault key wrap, and
 * ADR-010 entry encryption. No new construction here.
 *
 *   seed    <state>                  register + unlock, create entry "before"
 *   refresh <state>                  POST /auth/refresh with the kept token → 200;
 *                                    keep the rotated token (valid at backup time)
 *   add     <state> <label>          unlock, create entry <label>
 *   verify  <state> [--present a,b] [--absent c] [--refresh-refused]
 *                                    unlock, decrypt each present entry and compare,
 *                                    absent → 404; kept refresh token → 401 (§6)
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// argon2-browser's Emscripten loader fetch()es its .wasm when a global fetch
// exists (Node has one) and aborts: hand it the pinned bytes through the
// library's documented hook (same as tests/e2e/web/support/argon2-node.ts).
const here = path.dirname(fileURLToPath(import.meta.url));
const cryptoRequire = createRequire(path.resolve(here, '../../packages/crypto/package.json'));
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

const {
  decryptResourceSecret,
  deriveClientKeys,
  encryptResourceSecret,
  unwrapVaultKey,
  wrapVaultKey,
  PM_V1_SIZES,
} = await import('../../packages/crypto/src/client-derivation');
const { KDF_PARAMS } = await import('../../packages/crypto/src/kdf-params');

type VaultKey = Awaited<ReturnType<typeof unwrapVaultKey>>;

interface State {
  email: string;
  username: string;
  masterPassword: string;
  salt: string;
  verifierSecret: string;
  refreshToken: string;
  entries: Record<string, { id: string; name: string; secret: string }>;
}

const BASE = process.env.PM_DRILL_BASE ?? '';
if (!/^https:\/\//.test(BASE)) {
  console.error('PM_DRILL_BASE must be the https:// address of the stack');
  process.exit(2);
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const fromB64 = (text: string) => new Uint8Array(Buffer.from(text, 'base64'));
const rand = (n: number) => new Uint8Array(randomBytes(n));

async function call(
  method: string,
  route: string,
  body?: unknown,
  auth?: string,
): Promise<{ status: number; json: any }> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (auth) headers.authorization = `Bearer ${auth}`;
  const res = await fetch(`${BASE}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

function expectStatus(what: string, got: number, want: number): void {
  if (got !== want) throw new Error(`${what}: HTTP ${got}, expected ${want}`);
}

function load(file: string): State {
  return JSON.parse(readFileSync(file, 'utf8')) as State;
}

function save(file: string, state: State): void {
  writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
  chmodSync(file, 0o600);
}

async function unlock(state: State): Promise<{ accessToken: string; refreshToken: string; vaultKey: VaultKey }> {
  const { vaultKey: kek, authProof } = await deriveClientKeys(
    state.masterPassword,
    fromB64(state.salt),
    fromB64(state.verifierSecret),
  );
  const res = await call('POST', '/auth/unlock', { identifier: state.email, authProof: b64(authProof) });
  authProof.fill(0);
  expectStatus('POST /auth/unlock', res.status, 200);
  const vaultKey = await unwrapVaultKey(kek, {
    vaultKeyEncrypted: fromB64(res.json.vaultKeyEncrypted),
    vaultKeyIv: fromB64(res.json.vaultKeyIv),
    vaultKeyTag: fromB64(res.json.vaultKeyTag),
  });
  const { accessToken, refreshToken } = res.json as { accessToken: string; refreshToken: string };
  return { accessToken, refreshToken, vaultKey };
}

async function createEntry(state: State, label: string, accessToken: string, vaultKey: VaultKey): Promise<void> {
  const id = randomUUID();
  const secret = `drill-secret-${randomBytes(12).toString('hex')}`;
  const name = `drill-${label}-${randomBytes(3).toString('hex')}`;
  const blob = await encryptResourceSecret(vaultKey, id, { v: 1, password: secret });
  const res = await call(
    'POST',
    '/api/v1/resources',
    {
      id,
      name,
      type: 'username-password-uri',
      username: `${state.username}@example.test`,
      uri: 'https://drill.example.test/login',
      description: null,
      folderId: null,
      tagIds: [],
      secretCiphertext: blob.ciphertext,
      secretIv: blob.iv,
      secretTag: blob.tag,
    },
    accessToken,
  );
  expectStatus(`POST /api/v1/resources (${label})`, res.status, 201);
  state.entries[label] = { id, name, secret };
  console.log(`PASS  created entry "${label}"`);
}

async function seed(file: string): Promise<void> {
  const suffix = randomBytes(4).toString('hex');
  const masterPassword = `drill-${randomBytes(18).toString('base64url')}`;
  const salt = rand(PM_V1_SIZES.salt);
  const verifierSecret = rand(PM_V1_SIZES.verifierSecret);
  const { vaultKey: kek, authProof } = await deriveClientKeys(masterPassword, salt, verifierSecret);
  const plainVaultKey = rand(PM_V1_SIZES.vaultKey);
  const wrapped = await wrapVaultKey(kek, plainVaultKey);
  plainVaultKey.fill(0);
  const reg = await call('POST', '/auth/register', {
    email: `drill-${suffix}@example.test`,
    username: `drill-${suffix}`,
    salt: b64(salt),
    kdfParams: { ...KDF_PARAMS },
    verifierSecret: b64(verifierSecret),
    authProof: b64(authProof),
    vaultKeyEncrypted: b64(wrapped.vaultKeyEncrypted),
    vaultKeyIv: b64(wrapped.vaultKeyIv),
    vaultKeyTag: b64(wrapped.vaultKeyTag),
  });
  authProof.fill(0);
  expectStatus('POST /auth/register', reg.status, 201);
  console.log('PASS  registered a synthetic account');
  const state: State = {
    email: `drill-${suffix}@example.test`,
    username: `drill-${suffix}`,
    masterPassword,
    salt: b64(salt),
    verifierSecret: b64(verifierSecret),
    refreshToken: '',
    entries: {},
  };
  const s = await unlock(state);
  state.refreshToken = s.refreshToken;
  await createEntry(state, 'before', s.accessToken, s.vaultKey);
  save(file, state);
}

async function refresh(file: string): Promise<void> {
  const state = load(file);
  const { refreshToken } = state;
  const res = await call('POST', '/auth/refresh', { refreshToken });
  expectStatus('POST /auth/refresh (kept token, before the backup)', res.status, 200);
  const { refreshToken: rotated } = res.json as { refreshToken: string };
  state.refreshToken = rotated;
  save(file, state);
  console.log('PASS  kept refresh token is valid before the backup (rotated, new one kept)');
}

async function add(file: string, label: string): Promise<void> {
  const state = load(file);
  const s = await unlock(state);
  await createEntry(state, label, s.accessToken, s.vaultKey);
  save(file, state);
}

async function verify(file: string, present: string[], absent: string[], refreshRefused: boolean): Promise<void> {
  const state = load(file);
  const s = await unlock(state);
  console.log('PASS  the account unlocks (master password → vault key unwrapped)');
  for (const label of present) {
    const entry = state.entries[label];
    if (!entry) throw new Error(`no entry "${label}" in the drill state`);
    const res = await call('GET', `/api/v1/resources/${entry.id}`, undefined, s.accessToken);
    expectStatus(`GET entry "${label}"`, res.status, 200);
    const r = res.json.body;
    const payload = await decryptResourceSecret(s.vaultKey, entry.id, {
      ciphertext: r.secretCiphertext,
      iv: r.secretIv,
      tag: r.secretTag,
    });
    if (payload.password !== entry.secret || r.name !== entry.name) {
      throw new Error(`entry "${label}" came back different`);
    }
    console.log(`PASS  entry "${label}" is back and decrypts to the same secret`);
  }
  for (const label of absent) {
    const entry = state.entries[label];
    if (!entry) throw new Error(`no entry "${label}" in the drill state`);
    const res = await call('GET', `/api/v1/resources/${entry.id}`, undefined, s.accessToken);
    expectStatus(`GET entry "${label}" (created after the backup)`, res.status, 404);
    console.log(`PASS  entry "${label}" (made after the backup) is gone, as documented`);
  }
  if (refreshRefused) {
    const { refreshToken } = state;
    const res = await call('POST', '/auth/refresh', { refreshToken });
    expectStatus('POST /auth/refresh with the token kept before the backup (§6)', res.status, 401);
    console.log('PASS  refresh token kept before the backup → 401 (sessions invalidated by the restore)');
  }
}

function listArg(args: string[], flag: string): string[] {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1]!.split(',').filter(Boolean) : [];
}

const [command, file, ...rest] = process.argv.slice(2);
try {
  if (!file) throw new Error('missing state file');
  if (command === 'seed') await seed(file);
  else if (command === 'refresh') await refresh(file);
  else if (command === 'add' && rest[0]) await add(file, rest[0]);
  else if (command === 'verify')
    await verify(file, listArg(rest, '--present'), listArg(rest, '--absent'), rest.includes('--refresh-refused'));
  else throw new Error(`unknown command ${command ?? ''}`);
} catch (err: unknown) {
  console.log(`FAIL  ${err instanceof Error ? err.message : 'unknown error'}`);
  process.exit(1);
}
