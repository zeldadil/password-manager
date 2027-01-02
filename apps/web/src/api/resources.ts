/** @license
 * Resource API helpers for the create/edit form — FE-003e (t_59303b60).
 *
 * Crypto (ADR-010): the secret is sealed with `encryptResourceSecret` and
 * opened with `decryptResourceSecret` from `@password-manager/crypto/client`,
 * under the session's unwrapped vault key, bound to the resource id (AAD,
 * §4). This module never calls AES-GCM itself (§8).
 *
 * Wire contract (ADR-010 §5/§9/§10, BE-RES-2 t_7d75c413):
 *  - POST /resources carries a client-generated canonical lowercase UUID v4
 *    `id`; the secret is encrypted under that id before the request.
 *  - 409 on `/id` does not always mean a random collision: after a lost
 *    reply, a retry with the same id meets its own resource. So the client
 *    first GETs /resources/<id>: 200 = the earlier create landed (use it, no
 *    duplicate); 404 = a real collision → new id, re-encrypt, retry.
 *  - The caller keeps the id across attempts (`idRef`): an ambiguous failure
 *    (network error, 5xx, lost reply) is retried with the SAME id, which is
 *    what makes the 409 check above able to catch a duplicate.
 *  - Every encryption draws a fresh IV (inside `encryptResourceSecret`). A
 *    metadata-only PATCH never carries the secret triple: re-sending the
 *    stored IV is a 409 + security event on the server.
 *  - A password change re-encrypts the decrypted payload with the new
 *    password, keeping unknown keys as-is (§6). If the stored secret cannot be
 *    decrypted, nothing is sent: overwriting it would drop those keys.
 *
 * AR-2: the plaintext password is only ever a function argument here; it is
 * never logged, cached or put in an error.
 */

import {
  decryptResourceSecret,
  encryptResourceSecret,
  type ResourceSecretPayload,
} from '@password-manager/crypto/client'
import { ApiError } from './errors'

// ── Types ────────────────────────────────────────────────────────────────────

export type ResourceTypeId = 'username-password-uri' | 'password-and-description'

/** The fixed V1 resource types (ADR-004), in the order the form offers them. */
export const RESOURCE_TYPES: ReadonlyArray<{ value: ResourceTypeId; label: string }> = [
  { value: 'username-password-uri', label: 'Username, password, URI' },
  { value: 'password-and-description', label: 'Password and description' },
]

/** Fields of the ADR-004 Resource this module reads. */
export interface ResourceDto {
  id: string
  name: string
  username: string | null
  uri: string | null
  description: string | null
  type: string
  secretCiphertext: string
  secretIv: string
  secretTag: string
  folderId: string | null
  tagIds: string[]
  createdAt: string
  updatedAt: string
}

/** What the form edits: plaintext metadata only, never the secret. */
export interface ResourceFormValues {
  name: string
  username: string
  uri: string
  description: string
  type: ResourceTypeId
  folderId: string | null
  tagIds: string[]
}

/** Metadata part of a POST/PATCH body (no id, no secret). */
export interface ResourceMetadataBody {
  name?: string
  username?: string | null
  uri?: string | null
  description?: string | null
  type?: ResourceTypeId
  folderId?: string | null
  tagIds?: string[]
}

/** The subset of ApiClient these helpers use (a fake in unit tests). */
export interface ResourceClient {
  get<T>(path: string): Promise<T>
  post<T>(path: string, body?: unknown): Promise<T>
  patch<T>(path: string, body?: unknown): Promise<T>
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const RESOURCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** True for a canonical lowercase UUID: the only id form the AAD accepts. */
export function isResourceId(value: string | undefined): value is string {
  return typeof value === 'string' && RESOURCE_ID.test(value)
}

export function resourcePath(id: string): string {
  return `/resources/${encodeURIComponent(id)}`
}

function orNull(value: string): string | null {
  return value === '' ? null : value
}

/** Normalise the form values into the metadata part of a request body. */
export function toCreateBody(v: ResourceFormValues): Required<ResourceMetadataBody> {
  return {
    name: v.name.trim(),
    username: orNull(v.username),
    uri: orNull(v.uri.trim()),
    description: orNull(v.description),
    type: v.type,
    folderId: v.folderId,
    tagIds: [...v.tagIds],
  }
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every((x) => set.has(x))
}

/**
 * Only the metadata fields that differ between `initial` and `current`. Sending
 * unchanged fields has side effects (an unchanged folderId re-applies the
 * folder's permission mask), so they are left out.
 */
export function buildMetadataPatch(
  initial: ResourceFormValues,
  current: ResourceFormValues,
): ResourceMetadataBody {
  const before = toCreateBody(initial)
  const after = toCreateBody(current)
  const patch: ResourceMetadataBody = {}
  if (after.name !== before.name) patch.name = after.name
  if (after.username !== before.username) patch.username = after.username
  if (after.uri !== before.uri) patch.uri = after.uri
  if (after.description !== before.description) patch.description = after.description
  if (after.type !== before.type) patch.type = after.type
  if (after.folderId !== before.folderId) patch.folderId = after.folderId
  if (!sameSet(after.tagIds, before.tagIds)) patch.tagIds = after.tagIds
  return patch
}

/** Items per request: the API's MAX_PER_PAGE (its default is only 20). */
export const LIST_PER_PAGE = 100
/** Safety stop for a list read: 50 pages = 5000 items. */
export const LIST_MAX_PAGES = 50

export interface ListPagesResult<T> {
  items: T[]
  /** False when the read stopped at `maxPages` on a full page: more may exist. */
  complete: boolean
}

/**
 * Every item of a paginated list endpoint (`{ data, pagination }`), fetched
 * LIST_PER_PAGE at a time until a short page. The API body carries no total,
 * so a short (or empty) page is the only end marker. `path` may already carry
 * a query (e.g. `filter[search]`). Stopping at the page cap is reported
 * (`complete: false`), never silent (t_fc019d5c).
 */
export async function listAllPages<T>(
  client: Pick<ResourceClient, 'get'>,
  path: string,
  { maxPages = LIST_MAX_PAGES }: { maxPages?: number } = {},
): Promise<ListPagesResult<T>> {
  const sep = path.includes('?') ? '&' : '?'
  const items: T[] = []
  for (let page = 1; page <= maxPages; page++) {
    const body = await client.get<{ data: T[] } | T[]>(
      `${path}${sep}page=${page}&per_page=${LIST_PER_PAGE}`,
    )
    const data = Array.isArray(body) ? body : (body?.data ?? [])
    items.push(...data)
    if (Array.isArray(body) || data.length < LIST_PER_PAGE) return { items, complete: true }
  }
  return { items, complete: false }
}

/** {@link listAllPages}, items only (folder / tag lookups). */
export async function listAll<T>(client: Pick<ResourceClient, 'get'>, path: string): Promise<T[]> {
  return (await listAllPages<T>(client, path)).items
}

function isIdConflict(error: unknown): boolean {
  return error instanceof ApiError && error.httpStatus === 409 && error.details[0]?.field === '/id'
}

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.httpStatus === 404
}

async function seal(key: CryptoKey, id: string, payload: ResourceSecretPayload) {
  const blob = await encryptResourceSecret(key, id, payload)
  return { secretCiphertext: blob.ciphertext, secretIv: blob.iv, secretTag: blob.tag }
}

// ── Create ───────────────────────────────────────────────────────────────────

export interface CreateResult {
  resource: ResourceDto
  /** True when a 409 /id turned out to be this client's own earlier create. */
  recovered: boolean
}

export interface CreateOptions {
  /** Id generator (default `crypto.randomUUID`, canonical lowercase v4). */
  newId?: () => string
  /** Real id collisions tolerated before giving up (default 3 POSTs). */
  maxAttempts?: number
  /**
   * Extra keys sealed INSIDE the encrypted secret, next to the password
   * (ADR-014 §3: the browser import puts a Chrome note in `notes`). The sealed
   * plaintext is `{...secretExtra, v: 1, password}`, so `v` and `password`
   * always win. A manual create passes nothing and seals exactly
   * `{v: 1, password}`. Never sent as metadata.
   */
  secretExtra?: Readonly<Record<string, unknown>>
}

/**
 * Encrypt the password under `idRef.current` and POST the resource. See the
 * module docblock for the 409 /id rule. `idRef.current` is only replaced after
 * a GET has confirmed (404) that the id is not this client's.
 */
export async function createResource(
  client: ResourceClient,
  vaultKey: CryptoKey,
  values: ResourceFormValues,
  password: string,
  idRef: { current: string },
  { newId = () => crypto.randomUUID(), maxAttempts = 3, secretExtra }: CreateOptions = {},
): Promise<CreateResult> {
  const metadata = toCreateBody(values)
  for (let attempt = 1; ; attempt++) {
    const id = idRef.current
    const secret = await seal(vaultKey, id, { ...secretExtra, v: 1, password })
    try {
      const resource = await client.post<ResourceDto>('/resources', { id, ...metadata, ...secret })
      return { resource, recovered: false }
    } catch (error) {
      if (!isIdConflict(error)) throw error
      try {
        const existing = await client.get<ResourceDto>(resourcePath(id))
        return { resource: existing, recovered: true }
      } catch (lookup) {
        if (!isNotFound(lookup)) throw lookup
      }
      if (attempt >= maxAttempts) throw error
      idRef.current = newId()
    }
  }
}

// ── Update ───────────────────────────────────────────────────────────────────

/** A ready-to-send PATCH: the full body, and its metadata part alone. */
export interface PreparedUpdate {
  /** Metadata fields + (password change) the freshly sealed secret triple. */
  body: Record<string, unknown>
  /** The changed metadata only: what an optimistic UI may show (no secret). */
  metadata: ResourceMetadataBody
}

/**
 * Build the PATCH body for an edit, without sending it. With a non-empty
 * `newPassword`, the stored secret is fetched and decrypted now, the password
 * replaced (other keys kept) and the payload re-encrypted with a fresh IV under
 * the same id. Returns null when there is nothing to send.
 *
 * Split from the send (FE-003i) so the plaintext password is only needed while
 * the form is still on screen; the PATCH itself carries ciphertext only.
 */
export async function prepareResourceUpdate(
  client: Pick<ResourceClient, 'get'>,
  vaultKey: CryptoKey | null,
  id: string,
  initial: ResourceFormValues,
  current: ResourceFormValues,
  newPassword: string,
): Promise<PreparedUpdate | null> {
  const metadata = buildMetadataPatch(initial, current)
  const body: Record<string, unknown> = { ...metadata }
  if (newPassword !== '') {
    // A metadata-only edit needs no key; a password change does.
    if (!vaultKey) throw new Error('vault key required')
    const stored = await client.get<ResourceDto>(resourcePath(id))
    const payload = await decryptResourceSecret(vaultKey, id, {
      ciphertext: stored.secretCiphertext,
      iv: stored.secretIv,
      tag: stored.secretTag,
    })
    Object.assign(body, await seal(vaultKey, id, { ...payload, v: 1, password: newPassword }))
  }
  if (Object.keys(body).length === 0) return null
  return { body, metadata }
}

/** Send a body built by {@link prepareResourceUpdate}. */
export function sendResourceUpdate(
  client: Pick<ResourceClient, 'patch'>,
  id: string,
  prepared: PreparedUpdate,
): Promise<ResourceDto> {
  return client.patch<ResourceDto>(resourcePath(id), prepared.body)
}

/**
 * PATCH the changed metadata (and, with a non-empty `newPassword`, the
 * re-encrypted secret): {@link prepareResourceUpdate} then send. Returns null
 * when there is nothing to send.
 */
export async function updateResource(
  client: ResourceClient,
  vaultKey: CryptoKey | null,
  id: string,
  initial: ResourceFormValues,
  current: ResourceFormValues,
  newPassword: string,
): Promise<ResourceDto | null> {
  const prepared = await prepareResourceUpdate(client, vaultKey, id, initial, current, newPassword)
  return prepared ? sendResourceUpdate(client, id, prepared) : null
}
