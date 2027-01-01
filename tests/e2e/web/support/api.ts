/**
 * Seeding client for the E2E web suite (QA-002a, t_6adb0178).
 *
 * Every account, folder, tag and resource a spec needs is created HERE, through
 * the real public API, right before the test that uses it — never by a direct DB
 * insert and never from a stored data file (TEST_STRATEGY §7, AR-4). All values
 * come from the synthetic factories (`synthetic.ts`): random per run, reserved
 * TLDs only, nothing hard-coded.
 *
 * Resources are encrypted on the test side exactly as the Web UI does it
 * (architect decision on t_6adb0178): pm-v1 key derivation and the ADR-010
 * resource-secret format, both from `@password-manager/crypto/client`
 * (packages/crypto/src/client-derivation.ts, imported by path because the repo
 * root does not depend on the workspace package) — the same module apps/web
 * imports. A resource seeded here is therefore decryptable by
 * the Reveal button of the resource detail modal (FE-003d), which is what the
 * "view secret" step asserts.
 *
 * Secrets (master passwords, vault keys, tokens) exist only in memory for the
 * duration of the test. They are never logged and never attached to a report.
 */

import { randomUUID } from 'node:crypto';
// argon2-browser picks fetch() for its .wasm whenever a global fetch exists, which
// aborts under Node. This test-only hook hands it the pinned WASM bytes instead.
import './argon2-node';
import {
  decryptResourceSecret,
  deriveClientKeys,
  encryptResourceSecret,
  unwrapVaultKey,
  wrapVaultKey,
  PM_V1_SIZES,
  type ClientCryptoKey,
} from '../../../../packages/crypto/src/client-derivation';
import { KDF_PARAMS } from '../../../../packages/crypto/src/kdf-params';
import { E2E_API_URL } from './env';
import { syntheticAccount, syntheticSecretPassword, type SyntheticAccount } from './synthetic';

// ─── Wire helpers ───────────────────────────────────────────────────────────

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function fromB64(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'base64'));
}

function randomBytes(n: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(n));
}

export class ApiCallError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
    detail = '',
  ) {
    // Status, route and the server's rule message only (ADR-004 error envelopes
    // name the failed rule, never a received value).
    super(`${method} ${path} -> HTTP ${status}${detail ? `: ${detail}` : ''}`);
  }
}

function errorDetail(text: string): string {
  try {
    const parsed = JSON.parse(text) as { header?: { message?: string }; body?: unknown };
    const parts = [parsed.header?.message, parsed.body ? JSON.stringify(parsed.body) : undefined];
    return parts.filter(Boolean).join(' ').slice(0, 500);
  } catch {
    return '';
  }
}

async function call<T>(
  method: string,
  path: string,
  { body, auth, expect = [200, 201] }: { body?: unknown; auth?: string; expect?: number[] } = {},
): Promise<{ status: number; json: T }> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (auth) headers.authorization = `Bearer ${auth}`;
  const res = await fetch(`${E2E_API_URL}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!expect.includes(res.status)) {
    throw new ApiCallError(method, path, res.status, res.status >= 400 && res.status < 500 && res.status !== 401 ? errorDetail(await res.text()) : '');
  }
  const text = await res.text();
  return { status: res.status, json: (text ? JSON.parse(text) : null) as T };
}

/** `/api/v1` responses are wrapped in the ADR-004 envelope `{ header, body }`. */
interface Envelope<T> {
  body: T;
}

// ─── Accounts ───────────────────────────────────────────────────────────────

/** A registered synthetic account, with the material the test side needs to unlock it. */
export interface SeededAccount extends SyntheticAccount {
  id: string;
  /** Generated at registration; kept so the seeder can derive keys without a prelogin call. */
  salt: Uint8Array;
  verifierSecret: Uint8Array;
}

/** An unlocked API session for seeding (tokens + unwrapped vault key, memory only). */
export interface SeedSession {
  account: SeededAccount;
  accessToken: string;
  vaultKey: ClientCryptoKey;
}

/**
 * Register a fresh synthetic account through `POST /auth/register` (ADR-008 A §2),
 * building the body the way apps/web's `buildRegisterBody` does.
 */
export async function registerAccount(account: SyntheticAccount = syntheticAccount()): Promise<SeededAccount> {
  const salt = randomBytes(PM_V1_SIZES.salt);
  const verifierSecret = randomBytes(PM_V1_SIZES.verifierSecret);
  const { vaultKey, authProof } = await deriveClientKeys(account.masterPassword, salt, verifierSecret);
  const plaintextVaultKey = randomBytes(PM_V1_SIZES.vaultKey);
  try {
    const wrapped = await wrapVaultKey(vaultKey, plaintextVaultKey);
    const { json } = await call<{ id: string }>('POST', '/auth/register', {
      body: {
        email: account.email,
        username: account.username,
        salt: b64(salt),
        kdfParams: { ...KDF_PARAMS },
        verifierSecret: b64(verifierSecret),
        authProof: b64(authProof),
        vaultKeyEncrypted: b64(wrapped.vaultKeyEncrypted),
        vaultKeyIv: b64(wrapped.vaultKeyIv),
        vaultKeyTag: b64(wrapped.vaultKeyTag),
      },
      expect: [201],
    });
    return { ...account, id: json.id, salt, verifierSecret };
  } finally {
    plaintextVaultKey.fill(0);
    authProof.fill(0);
  }
}

/**
 * Unlock through `POST /auth/unlock` (ADR-008 A §3.2). The salt and verifier
 * secret are the ones drawn at registration, so no prelogin request is spent:
 * the prelogin IP limiter (20/min, A §6.3) is kept for the browser's own unlocks.
 */
export async function unlockAccount(account: SeededAccount): Promise<SeedSession> {
  const { vaultKey, authProof } = await deriveClientKeys(account.masterPassword, account.salt, account.verifierSecret);
  try {
    const { json } = await call<{
      accessToken: string;
      vaultKeyEncrypted: string;
      vaultKeyIv: string;
      vaultKeyTag: string;
    }>('POST', '/auth/unlock', {
      body: { identifier: account.email, authProof: b64(authProof) },
      expect: [200],
    });
    const unwrapped = await unwrapVaultKey(vaultKey, {
      vaultKeyEncrypted: fromB64(json.vaultKeyEncrypted),
      vaultKeyIv: fromB64(json.vaultKeyIv),
      vaultKeyTag: fromB64(json.vaultKeyTag),
    });
    const { accessToken } = json;
    return { account, accessToken, vaultKey: unwrapped };
  } finally {
    authProof.fill(0);
  }
}

/**
 * Seeding session for an account the test registered through the UI (the salt
 * and verifier secret were drawn in the browser): one `POST /auth/prelogin`
 * (A §3.1) fetches them, then the normal unlock runs.
 */
export async function unlockRegisteredAccount(account: SyntheticAccount): Promise<SeedSession> {
  const { json } = await call<{ salt: string; verifierSecret: string }>('POST', '/auth/prelogin', {
    body: { identifier: account.email },
    expect: [200],
  });
  return unlockAccount({
    ...account,
    id: '',
    salt: fromB64(json.salt),
    verifierSecret: fromB64(json.verifierSecret),
  });
}

/** Register + unlock in one step. */
export async function seedAccount(): Promise<SeedSession> {
  return unlockAccount(await registerAccount());
}

/**
 * Register + unlock, and also return a copy of the plaintext vault key bytes
 * (QA-002b, t_ee1e9be0). The leak checks of the security specs need the raw
 * key to prove it never reaches the console, the DOM or a URL; the browser and
 * `SeedSession` only ever hold it as a non-extractable CryptoKey. Synthetic,
 * per-test material, valid only against the ephemeral E2E database.
 */
export async function seedAccountWithVaultKeyBytes(): Promise<{ session: SeedSession; vaultKeyBytes: Uint8Array }> {
  const account = syntheticAccount();
  const salt = randomBytes(PM_V1_SIZES.salt);
  const verifierSecret = randomBytes(PM_V1_SIZES.verifierSecret);
  const { vaultKey, authProof } = await deriveClientKeys(account.masterPassword, salt, verifierSecret);
  const vaultKeyBytes = randomBytes(PM_V1_SIZES.vaultKey);
  try {
    const wrapped = await wrapVaultKey(vaultKey, vaultKeyBytes);
    const { json } = await call<{ id: string }>('POST', '/auth/register', {
      body: {
        email: account.email,
        username: account.username,
        salt: b64(salt),
        kdfParams: { ...KDF_PARAMS },
        verifierSecret: b64(verifierSecret),
        authProof: b64(authProof),
        vaultKeyEncrypted: b64(wrapped.vaultKeyEncrypted),
        vaultKeyIv: b64(wrapped.vaultKeyIv),
        vaultKeyTag: b64(wrapped.vaultKeyTag),
      },
      expect: [201],
    });
    const session = await unlockAccount({ ...account, id: json.id, salt, verifierSecret });
    return { session, vaultKeyBytes };
  } finally {
    authProof.fill(0);
  }
}

// ─── Vault content ──────────────────────────────────────────────────────────

export interface ResourceDTO {
  id: string;
  name: string;
  username: string | null;
  uri: string | null;
  folderId: string | null;
  tagIds: string[];
  permissionIds: string[];
}

export interface SeedResourceInput {
  name: string;
  username?: string | null;
  uri?: string | null;
  folderId?: string | null;
  tagIds?: string[];
  /** Plaintext description (the resource's notes field). */
  description?: string | null;
  /** Plaintext secret; defaults to a fresh synthetic one. */
  password?: string;
  /**
   * Extra keys of the ADR-010 §6 payload, carried through encryption unchanged
   * (the format's slot for later fields such as custom fields).
   */
  payloadExtras?: Record<string, unknown>;
}

export interface SeededResource extends ResourceDTO {
  /** The plaintext the test expects Reveal to show (memory only). */
  password: string;
}

/**
 * Create a resource with an ADR-010 encrypted secret — client-generated UUID v4 id (§5),
 * AES-256-GCM under the unwrapped vault key with the resource id as AAD (§4).
 */
export async function createResource(session: SeedSession, input: SeedResourceInput): Promise<SeededResource> {
  const id = randomUUID();
  const password = input.password ?? syntheticSecretPassword();
  const blob = await encryptResourceSecret(session.vaultKey, id, { ...input.payloadExtras, v: 1, password });
  const { json } = await call<Envelope<ResourceDTO>>('POST', '/api/v1/resources', {
    auth: session.accessToken,
    body: {
      id,
      name: input.name,
      type: 'username-password-uri',
      username: input.username ?? null,
      uri: input.uri ?? null,
      description: input.description ?? null,
      folderId: input.folderId ?? null,
      tagIds: input.tagIds ?? [],
      secretCiphertext: blob.ciphertext,
      secretIv: blob.iv,
      secretTag: blob.tag,
    },
    expect: [201],
  });
  return { ...json.body, password };
}

/** `PATCH /api/v1/resources/:id` with metadata fields only (e.g. a move into a folder). */
export async function updateResource(
  session: SeedSession,
  id: string,
  patch: { folderId?: string | null; tagIds?: string[]; name?: string },
): Promise<ResourceDTO> {
  const { json } = await call<Envelope<ResourceDTO>>('PATCH', `/api/v1/resources/${id}`, {
    auth: session.accessToken,
    body: patch,
    expect: [200],
  });
  return json.body;
}

/** `PATCH /api/v1/resources/:id` returning only the HTTP status (for authorization checks). */
export async function patchResourceStatus(
  session: SeedSession,
  id: string,
  patch: { name?: string },
): Promise<number> {
  const { status } = await call<unknown>('PATCH', `/api/v1/resources/${id}`, {
    auth: session.accessToken,
    body: patch,
    expect: [200, 403, 404],
  });
  return status;
}

/** `GET /api/v1/resources/:id` returning the HTTP status (200 / 403 / 404) and the DTO when readable. */
export async function readResource(
  session: SeedSession,
  id: string,
): Promise<{ status: number; resource: ResourceDTO | null }> {
  const { status, json } = await call<Envelope<ResourceDTO> | null>('GET', `/api/v1/resources/${id}`, {
    auth: session.accessToken,
    expect: [200, 403, 404],
  });
  return { status, resource: status === 200 && json ? json.body : null };
}

/** The stored record of a resource, secret triple included (GET /api/v1/resources/:id). */
export interface StoredResourceDTO extends ResourceDTO {
  description: string | null;
  type: string;
  secretCiphertext: string;
  secretIv: string;
  secretTag: string;
}

/**
 * Read a resource back through the API and decrypt its secret on the test side
 * with the ADR-010 primitives (`decryptResourceSecret`, AAD = resource id) under
 * the session's own vault key (QA-002a.2, t_30981437). This is independent of
 * the browser: it proves what the Web UI actually stored, not what it displays.
 * Throws `decryption failed` if the stored blob is not a valid ADR-010 record
 * for this id under this key.
 */
export async function readResourceSecret(
  session: SeedSession,
  id: string,
): Promise<{ resource: StoredResourceDTO; plaintext: string }> {
  const { json } = await call<Envelope<StoredResourceDTO>>('GET', `/api/v1/resources/${id}`, {
    auth: session.accessToken,
    expect: [200],
  });
  const resource = json.body;
  const payload = await decryptResourceSecret(session.vaultKey, id, {
    ciphertext: resource.secretCiphertext,
    iv: resource.secretIv,
    tag: resource.secretTag,
  });
  const plaintext = payload.password;
  return { resource, plaintext };
}

/**
 * Overwrite stored secret fields of a resource through `PATCH /api/v1/resources/:id`
 * (QA-002b, t_ee1e9be0). The server checks only the ADR-010 §9 decoded sizes, not
 * the cryptography, so a same-size altered blob is stored as-is: this is how the
 * tampered-ciphertext spec models an altered record at rest.
 */
export async function overwriteResourceSecretFields(
  session: SeedSession,
  id: string,
  fields: { secretCiphertext?: string; secretIv?: string; secretTag?: string },
): Promise<void> {
  await call<unknown>('PATCH', `/api/v1/resources/${id}`, {
    auth: session.accessToken,
    body: fields,
    expect: [200],
  });
}

export interface FolderDTO {
  id: string;
  name: string;
  parentId?: string | null;
  permissionMask: { level: 'read' | 'update' | 'owner'; granteeType: 'user' | 'group'; granteeId: string } | null;
}

export async function createFolder(
  session: SeedSession,
  input: { name: string; parentId?: string | null; permissionMask?: FolderDTO['permissionMask'] },
): Promise<FolderDTO> {
  const { json } = await call<Envelope<FolderDTO>>('POST', '/api/v1/folders', {
    auth: session.accessToken,
    body: {
      name: input.name,
      ...(input.parentId ? { parentId: input.parentId } : {}),
      permissionMask: input.permissionMask ?? null,
    },
    expect: [201],
  });
  return json.body;
}

/** `GET /api/v1/folders` (one page of 100: the specs create a handful at most). */
export async function listFolders(session: SeedSession): Promise<FolderDTO[]> {
  const { json } = await call<Envelope<{ data: FolderDTO[] }>>('GET', '/api/v1/folders?page=1&per_page=100', {
    auth: session.accessToken,
    expect: [200],
  });
  return json.body.data;
}

/**
 * `PATCH /api/v1/folders/:id` setting the permission mask. The Web UI has no mask
 * editor (sharing is post-MVP), so a spec that needs a mask on a folder created in
 * the UI sets it here.
 */
export async function setFolderPermissionMask(
  session: SeedSession,
  id: string,
  permissionMask: FolderDTO['permissionMask'],
): Promise<FolderDTO> {
  const { json } = await call<Envelope<FolderDTO>>('PATCH', `/api/v1/folders/${id}`, {
    auth: session.accessToken,
    body: { permissionMask },
    expect: [200],
  });
  return json.body;
}

export interface TagDTO {
  id: string;
  name: string;
}

export async function listTags(session: SeedSession): Promise<TagDTO[]> {
  const { json } = await call<Envelope<{ data: TagDTO[] }>>('GET', '/api/v1/tags', {
    auth: session.accessToken,
    expect: [200],
  });
  return json.body.data;
}

export async function createTag(session: SeedSession, input: { name: string }): Promise<TagDTO> {
  const { json } = await call<Envelope<TagDTO>>('POST', '/api/v1/tags', {
    auth: session.accessToken,
    body: { name: input.name, color: null },
    expect: [201],
  });
  return json.body;
}

/** `GET /api/v1/resources` with optional raw query string (e.g. `filter[search]=x`). */
export async function listResources(session: SeedSession, query = ''): Promise<ResourceDTO[]> {
  const { json } = await call<Envelope<{ data: ResourceDTO[] }>>('GET', `/api/v1/resources${query ? `?${query}` : ''}`, {
    auth: session.accessToken,
    expect: [200],
  });
  return json.body.data;
}

/** `DELETE /api/v1/resources/:id` (soft delete) through a second client, returning the HTTP status. */
export async function deleteResource(session: SeedSession, id: string): Promise<number> {
  const { status } = await call<unknown>('DELETE', `/api/v1/resources/${id}`, {
    auth: session.accessToken,
    expect: [200, 403, 404],
  });
  return status;
}
