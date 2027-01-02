/** @license
 * Unit tests for the resource API helpers (FE-003e, t_59303b60) — REAL crypto.
 *
 * The secret is sealed and opened with the shipped ADR-010 primitives under a
 * freshly generated, non-extractable AES-256-GCM key with the vault-key usages.
 * Only the HTTP layer is a fake (`FakeClient`), so every assertion on a POST or
 * PATCH body checks real ciphertext bound to the id that was sent.
 *
 * Contract pinned here (ADR-010 §2/§5/§6/§10, backend note on BE-RES-2, qa
 * note on 409 /id):
 *  - POST carries a client id and a secret encrypted under that id;
 *  - 409 `/id` → GET /resources/<id>: 200 = the earlier create landed (use it,
 *    no duplicate); 404 = real collision → new id, re-encrypt, retry;
 *  - a metadata-only PATCH never carries the secret fields;
 *  - a password change re-encrypts with a fresh IV and keeps unknown keys.
 *
 * AR-4: synthetic data only (example.test hosts, short generated literals).
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { decryptResourceSecret, encryptResourceSecret } from '@password-manager/crypto/client'
import { ApiError } from './errors'
import {
  RESOURCE_TYPES,
  buildMetadataPatch,
  createResource,
  isResourceId,
  listAll,
  listAllPages,
  prepareResourceUpdate,
  toCreateBody,
  updateResource,
  type ResourceClient,
  type ResourceDto,
  type ResourceFormValues,
} from './resources'

const ID_A = '0b6c3f9e-2d41-4c8a-9f1e-7a5b3c2d1e0f'
const ID_B = '6f1d2c3b-4a59-4e8d-8c7b-1a2b3c4d5e6f'
const PW = 'Synth-pw-4k9q'
const OTHER_PW = ['Synth', 'other', 'pw'].join('-')

let vaultKey: CryptoKey

beforeAll(async () => {
  vaultKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
})

function values(overrides: Partial<ResourceFormValues> = {}): ResourceFormValues {
  return {
    name: 'GitHub',
    username: 'octo-user',
    uri: 'https://git.example.test/login',
    description: 'Work account',
    type: 'username-password-uri',
    folderId: null,
    tagIds: [],
    ...overrides,
  }
}

function dto(id: string, overrides: Partial<ResourceDto> = {}): ResourceDto {
  return {
    id,
    name: 'GitHub',
    username: 'octo-user',
    uri: 'https://git.example.test/login',
    description: 'Work account',
    type: 'username-password-uri',
    secretCiphertext: 'AA==',
    secretIv: 'AAAAAAAAAAAAAAAA',
    secretTag: 'AAAAAAAAAAAAAAAAAAAAAA==',
    folderId: null,
    tagIds: [],
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  }
}

function httpError(status: number, field?: string): ApiError {
  return new ApiError({
    message: `status ${status}`,
    kind: 'http',
    httpStatus: status,
    details: field ? [{ code: 'E', field, message: 'rule' }] : [],
  })
}

type Call = { method: 'get' | 'post' | 'patch'; path: string; body?: unknown }

/** A fake ApiClient: each call shifts the next scripted outcome. */
function fakeClient(script: Array<(call: Call) => unknown>) {
  const calls: Call[] = []
  const next = async (call: Call) => {
    calls.push(call)
    const step = script.shift()
    if (!step) throw new Error(`unexpected call ${call.method} ${call.path}`)
    return step(call)
  }
  const client: ResourceClient = {
    get: <T>(path: string) => next({ method: 'get', path }) as Promise<T>,
    post: <T>(path: string, body?: unknown) => next({ method: 'post', path, body }) as Promise<T>,
    patch: <T>(path: string, body?: unknown) => next({ method: 'patch', path, body }) as Promise<T>,
  }
  return { client, calls }
}

type Body = Record<string, unknown>

function blobOf(body: unknown) {
  const b = body as Body
  return {
    ciphertext: b.secretCiphertext as string,
    iv: b.secretIv as string,
    tag: b.secretTag as string,
  }
}

describe('isResourceId', () => {
  it('accepts a canonical lowercase UUID and rejects anything else', () => {
    expect(isResourceId(ID_A)).toBe(true)
    expect(isResourceId(ID_A.toUpperCase())).toBe(false)
    expect(isResourceId('res-123')).toBe(false)
    expect(isResourceId('new')).toBe(false)
    expect(isResourceId(`${ID_A} `)).toBe(false)
  })
})

describe('RESOURCE_TYPES', () => {
  it('lists exactly the two V1 types of ADR-004, with labels', () => {
    expect(RESOURCE_TYPES.map((t) => t.value)).toEqual([
      'username-password-uri',
      'password-and-description',
    ])
    for (const t of RESOURCE_TYPES) expect(t.label.length).toBeGreaterThan(0)
  })
})

describe('toCreateBody', () => {
  it('trims the name and URI and sends empty optional fields as null', () => {
    const body = toCreateBody(
      values({ name: '  Mail  ', uri: '  ', username: '', description: '' }),
    )
    expect(body).toEqual({
      name: 'Mail',
      username: null,
      uri: null,
      description: null,
      type: 'username-password-uri',
      folderId: null,
      tagIds: [],
    })
  })
})

describe('buildMetadataPatch', () => {
  it('is empty when nothing changed (tag order does not count)', () => {
    const initial = values({ tagIds: ['t1', 't2'], folderId: 'f1' })
    expect(buildMetadataPatch(initial, values({ tagIds: ['t2', 't1'], folderId: 'f1' }))).toEqual(
      {},
    )
  })

  it('carries only the changed fields', () => {
    const initial = values({ folderId: 'f1', tagIds: ['t1'] })
    const patch = buildMetadataPatch(
      initial,
      values({ name: 'GitLab ', username: '', folderId: null, tagIds: ['t1', 't3'] }),
    )
    expect(patch).toEqual({ name: 'GitLab', username: null, folderId: null, tagIds: ['t1', 't3'] })
  })

  it('never contains a secret field', () => {
    const patch = buildMetadataPatch(values(), values({ type: 'password-and-description' }))
    expect(patch).toEqual({ type: 'password-and-description' })
    expect(Object.keys(patch).some((k) => k.startsWith('secret'))).toBe(false)
  })
})

describe('listAll', () => {
  it('pages with per_page=100 until a short page and concatenates the data', async () => {
    const full = Array.from({ length: 100 }, (_, i) => ({ id: `x${i}` }))
    const { client, calls } = fakeClient([
      () => ({ data: full, pagination: { page: 1, perPage: 100 } }),
      () => ({ data: [{ id: 'last' }], pagination: { page: 2, perPage: 100 } }),
    ])
    const all = await listAll<{ id: string }>(client, '/tags')
    expect(all).toHaveLength(101)
    expect(calls.map((c) => c.path)).toEqual([
      '/tags?page=1&per_page=100',
      '/tags?page=2&per_page=100',
    ])
  })

  it('accepts a bare array body (defensive)', async () => {
    const { client } = fakeClient([() => [{ id: 'a' }]])
    expect(await listAll<{ id: string }>(client, '/folders')).toEqual([{ id: 'a' }])
  })
})

describe('listAllPages (t_fc019d5c)', () => {
  const page = (n: number, prefix: string) =>
    Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}` }))

  it('reads past the first page and says the list is complete after a short page', async () => {
    const { client, calls } = fakeClient([
      () => ({ data: page(100, 'a'), pagination: { page: 1, perPage: 100 } }),
      () => ({ data: page(100, 'b'), pagination: { page: 2, perPage: 100 } }),
      () => ({ data: page(0, 'c'), pagination: { page: 3, perPage: 100 } }),
    ])
    const result = await listAllPages<{ id: string }>(client, '/resources')
    expect(result.items).toHaveLength(200)
    expect(result.complete).toBe(true)
    expect(calls.map((c) => c.path)).toEqual([
      '/resources?page=1&per_page=100',
      '/resources?page=2&per_page=100',
      '/resources?page=3&per_page=100',
    ])
  })

  it('appends page/per_page with & to a path that already has a query (search)', async () => {
    const { client, calls } = fakeClient([
      () => ({ data: page(100, 'a') }),
      () => ({ data: page(3, 'b') }),
    ])
    const result = await listAllPages<{ id: string }>(client, '/resources?filter[search]=git')
    expect(result).toEqual({ items: [...page(100, 'a'), ...page(3, 'b')], complete: true })
    expect(calls.map((c) => c.path)).toEqual([
      '/resources?filter[search]=git&page=1&per_page=100',
      '/resources?filter[search]=git&page=2&per_page=100',
    ])
  })

  it('says the list is NOT complete when it stops at the page cap on a full page', async () => {
    const { client, calls } = fakeClient([
      () => ({ data: page(100, 'a') }),
      () => ({ data: page(100, 'b') }),
    ])
    const result = await listAllPages<{ id: string }>(client, '/resources', { maxPages: 2 })
    expect(result.items).toHaveLength(200)
    expect(result.complete).toBe(false)
    expect(calls).toHaveLength(2)
  })
})

describe('createResource', () => {
  it('POSTs the client id with a secret encrypted under that id (ADR-010 §4/§5)', async () => {
    const idRef = { current: ID_A }
    const { client, calls } = fakeClient([
      (c) => dto(ID_A, { name: (c.body as Body).name as string }),
    ])
    const result = await createResource(client, vaultKey, values(), PW, idRef)

    expect(result).toEqual({ resource: expect.objectContaining({ id: ID_A }), recovered: false })
    expect(calls).toHaveLength(1)
    const [post] = calls
    expect(post.method).toBe('post')
    expect(post.path).toBe('/resources')
    const body = post.body as Body
    expect(body.id).toBe(ID_A)
    expect(body.name).toBe('GitHub')
    expect(body.tagIds).toEqual([])
    // The plaintext password is never in the body.
    expect(JSON.stringify(body)).not.toContain(PW)
    // The secret opens under ID_A only.
    const payload = await decryptResourceSecret(vaultKey, ID_A, blobOf(body))
    expect(payload).toEqual({ v: 1, password: PW })
    await expect(decryptResourceSecret(vaultKey, ID_B, blobOf(body))).rejects.toThrow(
      'decryption failed',
    )
  })

  it('seals exactly {v:1, password} when no extra secret keys are given (manual create unchanged, ADR-014 §3)', async () => {
    for (const options of [undefined, {}, { secretExtra: undefined }]) {
      const { client, calls } = fakeClient([() => dto(ID_A)])
      await createResource(client, vaultKey, values(), PW, { current: ID_A }, options)
      const payload = await decryptResourceSecret(vaultKey, ID_A, blobOf(calls[0].body))
      expect(Object.keys(payload).sort()).toEqual(['password', 'v'])
      expect(payload).toEqual({ v: 1, password: PW })
    }
  })

  it('adds the extra secret keys to the sealed plaintext only, never to the metadata (ADR-014 §3)', async () => {
    const note = 'Synth-note-recovery-7q2'
    const { client, calls } = fakeClient([() => dto(ID_A)])
    await createResource(
      client,
      vaultKey,
      values({ description: '' }),
      PW,
      { current: ID_A },
      {
        secretExtra: { notes: note },
      },
    )
    const body = calls[0].body as Body
    expect(JSON.stringify(body)).not.toContain(note)
    expect(body.description).toBeNull()
    const payload = await decryptResourceSecret(vaultKey, ID_A, blobOf(body))
    expect(payload).toEqual({ v: 1, password: PW, notes: note })
  })

  it('lets v and password win over extra keys of the same name (ADR-014 §3)', async () => {
    const { client, calls } = fakeClient([() => dto(ID_A)])
    await createResource(
      client,
      vaultKey,
      values(),
      PW,
      { current: ID_A },
      {
        secretExtra: { v: 2, password: OTHER_PW, notes: 'n' } as Record<string, unknown>,
      },
    )
    const payload = await decryptResourceSecret(vaultKey, ID_A, blobOf(calls[0].body))
    expect(payload).toEqual({ v: 1, password: PW, notes: 'n' })
  })

  it('re-seals the extra keys under the new id after a real 409 /id collision', async () => {
    const idRef = { current: ID_A }
    const { client, calls } = fakeClient([
      () => {
        throw httpError(409, '/id')
      },
      () => {
        throw httpError(404)
      },
      () => dto(ID_B),
    ])
    await createResource(client, vaultKey, values(), PW, idRef, {
      newId: () => ID_B,
      secretExtra: { notes: 'n2' },
    })
    const payload = await decryptResourceSecret(vaultKey, ID_B, blobOf(calls[2].body))
    expect(payload).toEqual({ v: 1, password: PW, notes: 'n2' })
  })

  it('on 409 /id then GET 200, uses the existing resource and creates no duplicate', async () => {
    const idRef = { current: ID_A }
    const { client, calls } = fakeClient([
      () => {
        throw httpError(409, '/id')
      },
      () => dto(ID_A),
    ])
    const result = await createResource(client, vaultKey, values(), PW, idRef)

    expect(result.recovered).toBe(true)
    expect(result.resource.id).toBe(ID_A)
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'post /resources',
      `get /resources/${ID_A}`,
    ])
    expect(idRef.current).toBe(ID_A)
  })

  it('on 409 /id then GET 404, draws a new id, re-encrypts under it and retries', async () => {
    const idRef = { current: ID_A }
    const newId = vi.fn(() => ID_B)
    const { client, calls } = fakeClient([
      () => {
        throw httpError(409, '/id')
      },
      () => {
        throw httpError(404)
      },
      () => dto(ID_B),
    ])
    const result = await createResource(client, vaultKey, values(), PW, idRef, { newId })

    expect(result).toEqual({ resource: expect.objectContaining({ id: ID_B }), recovered: false })
    expect(newId).toHaveBeenCalledTimes(1)
    expect(idRef.current).toBe(ID_B)
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'post /resources',
      `get /resources/${ID_A}`,
      'post /resources',
    ])
    const first = calls[0].body as Body
    const retry = calls[2].body as Body
    expect(retry.id).toBe(ID_B)
    // Re-encrypted: a fresh IV, bound to the new id.
    expect(retry.secretIv).not.toBe(first.secretIv)
    expect(await decryptResourceSecret(vaultKey, ID_B, blobOf(retry))).toEqual({
      v: 1,
      password: PW,
    })
    await expect(decryptResourceSecret(vaultKey, ID_A, blobOf(retry))).rejects.toThrow()
  })

  it('on 409 /id then a GET that fails otherwise, gives up without drawing a new id', async () => {
    const idRef = { current: ID_A }
    const newId = vi.fn(() => ID_B)
    const { client, calls } = fakeClient([
      () => {
        throw httpError(409, '/id')
      },
      () => {
        throw httpError(503)
      },
    ])
    await expect(
      createResource(client, vaultKey, values(), PW, idRef, { newId }),
    ).rejects.toMatchObject({
      httpStatus: 503,
    })
    expect(newId).not.toHaveBeenCalled()
    expect(idRef.current).toBe(ID_A)
    expect(calls).toHaveLength(2)
  })

  it('stops after a bounded number of real id collisions', async () => {
    const idRef = { current: ID_A }
    let n = 0
    const newId = () => `${String(++n).padStart(8, '0')}-2d41-4c8a-9f1e-7a5b3c2d1e0f`
    const script: Array<(c: Call) => unknown> = []
    for (let i = 0; i < 3; i++) {
      script.push(() => {
        throw httpError(409, '/id')
      })
      script.push(() => {
        throw httpError(404)
      })
    }
    const { client, calls } = fakeClient(script)
    await expect(
      createResource(client, vaultKey, values(), PW, idRef, { newId }),
    ).rejects.toMatchObject({
      httpStatus: 409,
    })
    expect(calls.filter((c) => c.method === 'post')).toHaveLength(3)
  })

  it('does not treat a 409 on /secretIv as an id conflict', async () => {
    const idRef = { current: ID_A }
    const { client, calls } = fakeClient([
      () => {
        throw httpError(409, '/secretIv')
      },
    ])
    await expect(createResource(client, vaultKey, values(), PW, idRef)).rejects.toMatchObject({
      httpStatus: 409,
    })
    expect(calls).toHaveLength(1)
  })

  it('keeps the same id when the POST fails ambiguously, so a retry cannot duplicate', async () => {
    const idRef = { current: ID_A }
    const { client } = fakeClient([
      () => {
        throw new ApiError({ message: 'Network error', kind: 'network' })
      },
    ])
    await expect(createResource(client, vaultKey, values(), PW, idRef)).rejects.toBeInstanceOf(
      ApiError,
    )
    expect(idRef.current).toBe(ID_A)
  })
})

describe('updateResource', () => {
  it('sends a metadata-only PATCH without any secret field and without a GET', async () => {
    const { client, calls } = fakeClient([() => dto(ID_A, { name: 'GitLab' })])
    const initial = values()
    await updateResource(client, vaultKey, ID_A, initial, values({ name: 'GitLab' }), '')

    expect(calls).toEqual([
      { method: 'patch', path: `/resources/${ID_A}`, body: { name: 'GitLab' } },
    ])
  })

  it('sends nothing when nothing changed', async () => {
    const { client, calls } = fakeClient([])
    const result = await updateResource(client, vaultKey, ID_A, values(), values(), '')
    expect(result).toBeNull()
    expect(calls).toHaveLength(0)
  })

  it('re-encrypts a new password with a fresh IV, under the same id, keeping unknown keys', async () => {
    const stored = await encryptResourceSecret(vaultKey, ID_A, {
      v: 1,
      password: 'old-pw-1',
      notes: 'kept as-is',
    })
    const { client, calls } = fakeClient([
      () =>
        dto(ID_A, {
          secretCiphertext: stored.ciphertext,
          secretIv: stored.iv,
          secretTag: stored.tag,
        }),
      () => dto(ID_A),
    ])
    await updateResource(client, vaultKey, ID_A, values(), values({ name: 'GitLab' }), PW)

    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `get /resources/${ID_A}`,
      `patch /resources/${ID_A}`,
    ])
    const body = calls[1].body as Body
    expect(body.name).toBe('GitLab')
    expect(body.secretIv).not.toBe(stored.iv)
    expect(JSON.stringify(body)).not.toContain(PW)
    expect(await decryptResourceSecret(vaultKey, ID_A, blobOf(body))).toEqual({
      v: 1,
      password: PW,
      notes: 'kept as-is',
    })
  })

  it('prepareResourceUpdate builds the body (GET + re-encrypt) without sending the PATCH', async () => {
    const stored = await encryptResourceSecret(vaultKey, ID_A, { v: 1, password: 'old-pw-1' })
    const { client, calls } = fakeClient([
      () =>
        dto(ID_A, {
          secretCiphertext: stored.ciphertext,
          secretIv: stored.iv,
          secretTag: stored.tag,
        }),
    ])
    const prepared = await prepareResourceUpdate(
      client,
      vaultKey,
      ID_A,
      values(),
      values({ name: 'GitLab' }),
      PW,
    )
    expect(calls.map((c) => c.method)).toEqual(['get'])
    expect(prepared?.metadata).toEqual({ name: 'GitLab' })
    expect(Object.keys(prepared?.body ?? {}).sort()).toEqual([
      'name',
      'secretCiphertext',
      'secretIv',
      'secretTag',
    ])
    expect(JSON.stringify(prepared)).not.toContain(PW)
  })

  it('prepareResourceUpdate returns null when nothing changed', async () => {
    const { client } = fakeClient([])
    expect(await prepareResourceUpdate(client, vaultKey, ID_A, values(), values(), '')).toBeNull()
  })

  it('refuses to overwrite a secret it cannot decrypt, and sends no PATCH', async () => {
    const foreign = await encryptResourceSecret(vaultKey, ID_B, { v: 1, password: 'x-1' })
    const { client, calls } = fakeClient([
      () =>
        dto(ID_A, {
          secretCiphertext: foreign.ciphertext,
          secretIv: foreign.iv,
          secretTag: foreign.tag,
        }),
    ])
    await expect(updateResource(client, vaultKey, ID_A, values(), values(), PW)).rejects.toThrow(
      'decryption failed',
    )
    expect(calls).toHaveLength(1)
  })
})

describe('prepareResourceUpdate — decryption logic (FE-003j, t_70373f4b)', () => {
  function storedDto(id: string, blob: ReturnType<typeof blobOf>) {
    return dto(id, { secretCiphertext: blob.ciphertext, secretIv: blob.iv, secretTag: blob.tag })
  }

  it('a password change without a vault key fails before any request', async () => {
    const { client, calls } = fakeClient([])
    await expect(prepareResourceUpdate(client, null, ID_A, values(), values(), PW)).rejects.toThrow(
      'vault key required',
    )
    expect(calls).toHaveLength(0)
  })

  it('a metadata-only edit needs no vault key and never reads the secret', async () => {
    const { client, calls } = fakeClient([])
    const prepared = await prepareResourceUpdate(
      client,
      null,
      ID_A,
      values(),
      values({ name: 'GitLab' }),
      '',
    )
    expect(prepared).toEqual({ body: { name: 'GitLab' }, metadata: { name: 'GitLab' } })
    expect(calls).toHaveLength(0)
  })

  it('opens and re-seals under the id it was asked for, not the id in the GET reply (AAD)', async () => {
    // The stored blob is bound to ID_A; the reply claims to be ID_B. Trusting the
    // reply's id would fail the tag check (or, worse, re-seal under ID_B).
    const stored = await encryptResourceSecret(vaultKey, ID_A, { v: 1, password: 'old-pw-1' })
    const { client } = fakeClient([() => storedDto(ID_B, stored)])
    const prepared = await prepareResourceUpdate(client, vaultKey, ID_A, values(), values(), PW)
    const blob = blobOf(prepared?.body)
    expect(await decryptResourceSecret(vaultKey, ID_A, blob)).toEqual({ v: 1, password: PW })
    await expect(decryptResourceSecret(vaultKey, ID_B, blob)).rejects.toThrow('decryption failed')
  })

  it('a secret sealed under another vault key is refused with the generic error', async () => {
    const otherKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ])
    const stored = await encryptResourceSecret(otherKey, ID_A, { v: 1, password: 'old-pw-1' })
    const { client, calls } = fakeClient([() => storedDto(ID_A, stored)])
    await expect(
      prepareResourceUpdate(client, vaultKey, ID_A, values(), values(), PW),
    ).rejects.toThrow(/^decryption failed$/)
    expect(calls.map((c) => c.method)).toEqual(['get'])
  })

  type SecretBlob = ReturnType<typeof blobOf>
  it.each<[string, (b: SecretBlob) => SecretBlob]>([
    ['a truncated IV', (b) => ({ ...b, iv: b.iv.slice(0, 8) })],
    ['a missing tag', (b) => ({ ...b, tag: '' })],
    ['a ciphertext that is not base64', (b) => ({ ...b, ciphertext: '%%%not-b64%%%' })],
  ])('a malformed stored blob (%s) is refused with the generic error', async (_label, mangle) => {
    const stored = await encryptResourceSecret(vaultKey, ID_A, { v: 1, password: 'old-pw-1' })
    const { client } = fakeClient([() => storedDto(ID_A, mangle(stored))])
    await expect(
      prepareResourceUpdate(client, vaultKey, ID_A, values(), values(), PW),
    ).rejects.toThrow(/^decryption failed$/)
  })
})
