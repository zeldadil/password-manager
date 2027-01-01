/**
 * t_148caf70 (QA, ADR-015 verification) — test client for qa-cycle.sh.
 *
 * Derived from deploy/smoke/backup-drill-client.mts (same shipped pm-v1 client
 * crypto, packages/crypto/src/client-derivation.ts; no new construction), with
 * what the QA acceptance criteria need on top:
 *   - several synthetic accounts, several entries each, every metadata field
 *     filled (name, username, uri, description);
 *   - the raw vault key generated at registration is KEPT in the 0600 state file
 *     (throw-away synthetic account) so that the archive and the decrypted
 *     database can be searched for it (AC2: "no unwrapped vault key");
 *   - `verify` compares the FULL list of the account's entries with what was
 *     created (same ids, nothing extra, every field equal, every secret decrypts
 *     to the same value), not only one entry;
 *   - `scan` searches binary files for the secret needles and for positive
 *     controls, and prints counts only (never a value).
 * AR-4: random synthetic data, reserved `.example.test` addresses.
 *
 *   seed    <state> <n-entries>
 *   verify  <state> [--refresh-refused]
 *   refresh <state>
 *   scan    <label> <file> <state>...   → one line per needle class: found / absent
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

const { decryptResourceSecret, deriveClientKeys, encryptResourceSecret, unwrapVaultKey, wrapVaultKey, PM_V1_SIZES } =
  await import('../../packages/crypto/src/client-derivation');
const { KDF_PARAMS } = await import('../../packages/crypto/src/kdf-params');

type VaultKey = Awaited<ReturnType<typeof unwrapVaultKey>>;

interface Entry {
  id: string;
  name: string;
  username: string;
  uri: string;
  description: string;
  secret: string;
}
interface State {
  email: string;
  username: string;
  masterPassword: string;
  salt: string;
  verifierSecret: string;
  vaultKeyRaw: string; // QA only: the unwrapped vault key, to search for it
  vaultKeyEncrypted: string; // positive control: the wrapped key must be in the DB
  refreshToken: string;
  entries: Entry[];
}

const BASE = process.env.PM_DRILL_BASE ?? '';
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const fromB64 = (text: string) => new Uint8Array(Buffer.from(text, 'base64'));
const rand = (n: number) => new Uint8Array(randomBytes(n));

async function call(method: string, route: string, body?: unknown, auth?: string): Promise<{ status: number; json: any }> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (auth) headers.authorization = `Bearer ${auth}`;
  const res = await fetch(`${BASE}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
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
const load = (file: string): State => JSON.parse(readFileSync(file, 'utf8')) as State;
function save(file: string, state: State): void {
  writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
  chmodSync(file, 0o600);
}
const unwrapBody = (j: any) => (j && typeof j === 'object' && 'body' in j ? j.body : j);

async function unlock(state: State): Promise<{ accessToken: string; refreshToken: string; vaultKey: VaultKey }> {
  const { vaultKey: kek, authProof } = await deriveClientKeys(state.masterPassword, fromB64(state.salt), fromB64(state.verifierSecret));
  const res = await call('POST', '/auth/unlock', { identifier: state.email, authProof: b64(authProof) });
  authProof.fill(0);
  expectStatus('POST /auth/unlock', res.status, 200);
  const j = unwrapBody(res.json);
  const vaultKey = await unwrapVaultKey(kek, {
    vaultKeyEncrypted: fromB64(j.vaultKeyEncrypted),
    vaultKeyIv: fromB64(j.vaultKeyIv),
    vaultKeyTag: fromB64(j.vaultKeyTag),
  });
  return { accessToken: j.accessToken, refreshToken: j.refreshToken, vaultKey };
}

async function seed(file: string, n: number): Promise<void> {
  const suffix = randomBytes(4).toString('hex');
  const masterPassword = `qa148-${randomBytes(18).toString('base64url')}`;
  const salt = rand(PM_V1_SIZES.salt);
  const verifierSecret = rand(PM_V1_SIZES.verifierSecret);
  const { vaultKey: kek, authProof } = await deriveClientKeys(masterPassword, salt, verifierSecret);
  const plainVaultKey = rand(PM_V1_SIZES.vaultKey);
  const vaultKeyRaw = b64(plainVaultKey);
  const wrapped = await wrapVaultKey(kek, plainVaultKey);
  plainVaultKey.fill(0);
  const email = `qa148-${suffix}@example.test`;
  const reg = await call('POST', '/auth/register', {
    email,
    username: `qa148-${suffix}`,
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
  const state: State = {
    email,
    username: `qa148-${suffix}`,
    masterPassword,
    salt: b64(salt),
    verifierSecret: b64(verifierSecret),
    vaultKeyRaw,
    vaultKeyEncrypted: b64(wrapped.vaultKeyEncrypted),
    refreshToken: '',
    entries: [],
  };
  const s = await unlock(state);
  state.refreshToken = s.refreshToken;
  for (let i = 0; i < n; i++) {
    const id = randomUUID();
    const e: Entry = {
      id,
      name: `qa148-entry-${i}-${randomBytes(4).toString('hex')}`,
      username: `qa148-login-${randomBytes(4).toString('hex')}@example.test`,
      uri: `https://qa148-${randomBytes(4).toString('hex')}.example.test/login`,
      description: `qa148-note-${randomBytes(6).toString('hex')}`,
      secret: `qa148-secret-${randomBytes(12).toString('hex')}`,
    };
    const blob = await encryptResourceSecret(s.vaultKey, id, { v: 1, password: e.secret });
    const res = await call(
      'POST',
      '/api/v1/resources',
      {
        id,
        name: e.name,
        type: 'username-password-uri',
        username: e.username,
        uri: e.uri,
        description: e.description,
        folderId: null,
        tagIds: [],
        secretCiphertext: blob.ciphertext,
        secretIv: blob.iv,
        secretTag: blob.tag,
      },
      s.accessToken,
    );
    expectStatus(`POST /api/v1/resources (#${i})`, res.status, 201);
    state.entries.push(e);
  }
  save(file, state);
  console.log(`PASS  seeded account ${path.basename(file)} with ${n} entries`);
}

async function refresh(file: string): Promise<void> {
  const state = load(file);
  const { refreshToken } = state;
  const res = await call('POST', '/auth/refresh', { refreshToken });
  expectStatus('POST /auth/refresh (kept token, before the backup)', res.status, 200);
  state.refreshToken = unwrapBody(res.json).refreshToken;
  save(file, state);
  console.log(`PASS  ${path.basename(file)}: refresh token valid before the backup (rotated, new one kept)`);
}

async function verify(file: string, refreshRefused: boolean): Promise<void> {
  const state = load(file);
  const tag = path.basename(file);
  const s = await unlock(state);
  console.log(`PASS  ${tag}: unlocks with the same master password (vault key unwrapped)`);
  const res = await call('GET', '/api/v1/resources?per_page=100', undefined, s.accessToken);
  expectStatus('GET /api/v1/resources', res.status, 200);
  const list: any[] = unwrapBody(res.json).data;
  const want = new Map(state.entries.map((e) => [e.id, e]));
  if (list.length !== state.entries.length) throw new Error(`${tag}: ${list.length} entries listed, ${state.entries.length} expected`);
  let same = 0;
  for (const r of list) {
    const e = want.get(r.id);
    if (!e) throw new Error(`${tag}: unexpected entry id in the list`);
    if (r.name !== e.name || r.username !== e.username || r.uri !== e.uri || r.description !== e.description) {
      throw new Error(`${tag}: metadata of an entry came back different`);
    }
    const payload = await decryptResourceSecret(s.vaultKey, e.id, { ciphertext: r.secretCiphertext, iv: r.secretIv, tag: r.secretTag });
    if (payload.password !== e.secret) throw new Error(`${tag}: a secret came back different`);
    same++;
  }
  console.log(`PASS  ${tag}: ${same}/${state.entries.length} entries back, same ids, same metadata, secrets decrypt to the same values, nothing extra`);
  if (refreshRefused) {
    const { refreshToken } = state;
    const r = await call('POST', '/auth/refresh', { refreshToken });
    expectStatus(`${tag}: POST /auth/refresh with the token kept before the backup`, r.status, 401);
    console.log(`PASS  ${tag}: refresh token kept before the backup → 401 (sessions purged by the restore)`);
  }
}

function count(hay: Buffer, needle: Buffer): number {
  if (needle.length === 0) return 0;
  let n = 0;
  let i = hay.indexOf(needle);
  while (i >= 0) {
    n++;
    i = hay.indexOf(needle, i + 1);
  }
  return n;
}

// Each class: representations searched (utf8 text, raw bytes, base64, hex).
function needles(states: State[]): { secret: Record<string, Buffer[]>; control: Record<string, Buffer[]> } {
  const reps = (raw: Buffer) => [raw, Buffer.from(raw.toString('base64')), Buffer.from(raw.toString('hex'))];
  const txt = (s: string) => Buffer.from(s, 'utf8');
  const secret: Record<string, Buffer[]> = {
    'master password': states.map((s) => txt(s.masterPassword)),
    'entry secret (clear)': states.flatMap((s) => s.entries.map((e) => txt(e.secret))),
    'unwrapped vault key (raw/b64/hex)': states.flatMap((s) => reps(Buffer.from(s.vaultKeyRaw, 'base64'))),
    'refresh token': states.map((s) => txt(s.refreshToken)),
  };
  const control: Record<string, Buffer[]> = {
    'account e-mail': states.map((s) => txt(s.email)),
    'entry name': states.flatMap((s) => s.entries.map((e) => txt(e.name))),
    'entry username/uri/description': states.flatMap((s) => s.entries.flatMap((e) => [txt(e.username), txt(e.uri), txt(e.description)])),
    'wrapped vault key (ADR-008 wrap, raw)': states.map((s) => Buffer.from(s.vaultKeyEncrypted, 'base64')),
  };
  return { secret, control };
}

function scan(label: string, file: string, stateFiles: string[]): void {
  const hay = readFileSync(file);
  const { secret, control } = needles(stateFiles.map(load));
  for (const [cls, list] of Object.entries(secret)) {
    const hits = list.map((nd) => count(hay, nd)).reduce((a, b) => a + b, 0);
    console.log(`${label}  secret   ${cls}: ${hits} hit(s) over ${list.length} needle(s)`);
  }
  for (const [cls, list] of Object.entries(control)) {
    const found = list.filter((nd) => count(hay, nd) > 0).length;
    console.log(`${label}  control  ${cls}: ${found}/${list.length} needle(s) found`);
  }
}

const [command, a1, ...rest] = process.argv.slice(2);
try {
  if (command === 'scan' && a1 && rest.length >= 2) scan(a1, rest[0]!, rest.slice(1));
  else {
    if (!/^https:\/\//.test(BASE)) throw new Error('PM_DRILL_BASE must be the https:// address of the stack');
    if (!a1) throw new Error('missing state file');
    if (command === 'seed') await seed(a1, Number(rest[0] ?? '3'));
    else if (command === 'refresh') await refresh(a1);
    else if (command === 'verify') await verify(a1, rest.includes('--refresh-refused'));
    else throw new Error(`unknown command ${command ?? ''}`);
  }
} catch (err: unknown) {
  console.log(`FAIL  ${err instanceof Error ? err.message : 'unknown error'}`);
  process.exit(1);
}
