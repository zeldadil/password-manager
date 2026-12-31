/** @license
 * Unit tests for the optimistic resource edit runner (FE-003i, t_c7258993).
 *
 * Real QueryClient, real store; only `send` (the PATCH) is a controllable
 * promise. AR-4: synthetic data only.
 */

import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './errors'
import { EDIT_MESSAGES, startOptimisticEdit } from './optimisticEdit'
import { overlayRow, useResourceSaveStore } from '../stores/resourceSaveStore'

const ID = '0b6c3f9e-2d41-4c8a-9f1e-7a5b3c2d1e0f'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function httpError(status: number, kind: ApiError['kind'] = 'http'): ApiError {
  return new ApiError({ message: `status ${status}`, kind, httpStatus: status })
}

let queryClient: QueryClient

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})

afterEach(() => {
  useResourceSaveStore.getState().reset()
  vi.restoreAllMocks()
})

function start(send: () => Promise<unknown>) {
  return startOptimisticEdit({
    queryClient,
    resourceId: ID,
    resourceName: 'GitHub',
    patch: { name: 'GitLab' },
    send,
  })
}

describe('startOptimisticEdit — apply', () => {
  it('shows the patch at once, before the request settles', () => {
    const request = deferred<unknown>()
    void start(() => request.promise)
    expect(useResourceSaveStore.getState().pending[ID].patch).toEqual({ name: 'GitLab' })
    request.resolve({})
  })
})

describe('startOptimisticEdit — success', () => {
  it('refetches the lists and the detail, then drops the overlay; no notice', async () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    queryClient.setQueryData(['resource-form', 'resource', ID], { name: 'GitHub' })
    const outcome = await start(async () => ({}))
    expect(outcome).toBe('saved')
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['resources'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['resource-metadata', ID] })
    expect(queryClient.getQueryData(['resource-form', 'resource', ID])).toBeUndefined()
    expect(useResourceSaveStore.getState().pending[ID]).toBeUndefined()
    expect(useResourceSaveStore.getState().notices).toEqual([])
  })

  it('keeps the overlay until the refetch is done (no flash of the old values)', async () => {
    const refetch = deferred<void>()
    vi.spyOn(queryClient, 'invalidateQueries').mockReturnValue(refetch.promise)
    const outcome = start(async () => ({}))
    await Promise.resolve()
    await Promise.resolve()
    expect(useResourceSaveStore.getState().pending[ID]).toBeDefined()
    refetch.resolve()
    await outcome
    expect(useResourceSaveStore.getState().pending[ID]).toBeUndefined()
  })
})

describe('startOptimisticEdit — rollback on API error', () => {
  it.each([
    [400, 'http', EDIT_MESSAGES.rejected('GitHub'), true],
    [403, 'http', EDIT_MESSAGES.forbidden('GitHub'), true],
    [404, 'http', EDIT_MESSAGES.gone('GitHub'), false],
    [409, 'http', EDIT_MESSAGES.failed('GitHub'), true],
    [500, 'http', EDIT_MESSAGES.unconfirmed('GitHub'), true],
    [0, 'network', EDIT_MESSAGES.unconfirmed('GitHub'), true],
    [200, 'envelope', EDIT_MESSAGES.unconfirmed('GitHub'), true],
  ] as const)(
    '%s (%s): drops the overlay, refetches, and leaves a notice',
    async (status, kind, message, canEditAgain) => {
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
      const outcome = await start(async () => {
        throw httpError(status, kind)
      })
      expect(outcome).toBe('failed')
      expect(useResourceSaveStore.getState().pending[ID]).toBeUndefined()
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['resources'] })
      expect(useResourceSaveStore.getState().notices).toEqual([
        expect.objectContaining({ resourceId: ID, message, canEditAgain }),
      ])
    },
  )

  it('a non-API error is reported as not confirmed', async () => {
    await start(async () => {
      throw new Error('boom')
    })
    expect(useResourceSaveStore.getState().notices[0].message).toBe(
      EDIT_MESSAGES.unconfirmed('GitHub'),
    )
  })

  it('a 401 after a refused refresh (session ended) rolls back but leaves no notice', async () => {
    await start(async () => {
      throw httpError(401, 'unauthorized')
    })
    expect(useResourceSaveStore.getState().pending[ID]).toBeUndefined()
    expect(useResourceSaveStore.getState().notices).toEqual([])
  })

  it('the rollback of an older edit leaves a newer one in place', async () => {
    const older = deferred<unknown>()
    const first = start(() => older.promise)
    const newer = deferred<unknown>()
    void startOptimisticEdit({
      queryClient,
      resourceId: ID,
      resourceName: 'GitHub',
      patch: { name: 'Newer' },
      send: () => newer.promise,
    })
    older.reject(httpError(500))
    await first
    expect(useResourceSaveStore.getState().pending[ID].patch.name).toBe('Newer')
    newer.resolve({})
  })

  it('the notice carries no secret material, only the name and a fixed message', async () => {
    await start(async () => {
      throw new ApiError({
        message: 'secretCiphertext=AAAA', // a hostile server message is not echoed
        kind: 'http',
        httpStatus: 400,
      })
    })
    expect(JSON.stringify(useResourceSaveStore.getState())).not.toContain('secretCiphertext')
  })

  it('an older edit that fails while a newer one is pending drops only its own fields', async () => {
    const older = deferred<unknown>()
    const first = start(() => older.promise) // { name: 'GitLab' }
    const newer = deferred<unknown>()
    const second = startOptimisticEdit({
      queryClient,
      resourceId: ID,
      resourceName: 'GitHub',
      patch: { description: 'desc-B' },
      send: () => newer.promise,
    })
    older.reject(httpError(400))
    await first
    // The vault must not show the rejected name next to "Nothing was saved".
    expect(useResourceSaveStore.getState().pending[ID].patch).toEqual({ description: 'desc-B' })
    expect(useResourceSaveStore.getState().notices).toHaveLength(1)
    newer.resolve({})
    await second
    expect(useResourceSaveStore.getState().pending[ID]).toBeUndefined()
  })
})

describe('startOptimisticEdit — the session ended before the answer (lock, sign-out, expiry)', () => {
  it.each([
    ['403', () => Promise.reject(httpError(403))],
    ['500', () => Promise.reject(httpError(500))],
    ['network', () => Promise.reject(httpError(0, 'network'))],
    ['unexpected throw', () => Promise.reject(new Error('boom'))],
    ['success', () => Promise.resolve({})],
  ] as const)('%s: discarded — no notice, no overlay, no refetch', async (_label, answer) => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const pending = deferred<void>()
    const outcome = start(() => pending.promise.then(answer))
    useResourceSaveStore.getState().reset() // SessionProvider.clear()
    pending.resolve()
    expect(await outcome).toBe('discarded')
    expect(useResourceSaveStore.getState().notices).toEqual([])
    expect(useResourceSaveStore.getState().pending).toEqual({})
    expect(invalidate).not.toHaveBeenCalled()
  })

  it('an edit started in the next session is not touched by the old one', async () => {
    const old = deferred<unknown>()
    const first = start(() => old.promise)
    useResourceSaveStore.getState().reset()
    const fresh = deferred<unknown>()
    void startOptimisticEdit({
      queryClient,
      resourceId: ID,
      resourceName: 'GitHub',
      patch: { name: 'Fresh' },
      send: () => fresh.promise,
    })
    old.reject(httpError(403))
    expect(await first).toBe('discarded')
    expect(useResourceSaveStore.getState().pending[ID].patch).toEqual({ name: 'Fresh' })
    expect(useResourceSaveStore.getState().notices).toEqual([])
    fresh.resolve({})
  })

  it('a session that ends during the post-save refetch: discarded, nothing settled or noticed (FE-003j)', async () => {
    const refetch = deferred<void>()
    vi.spyOn(queryClient, 'invalidateQueries').mockReturnValue(refetch.promise)
    const outcome = start(async () => ({}))
    await Promise.resolve()
    await Promise.resolve()
    useResourceSaveStore.getState().reset() // locked while the vault re-reads
    const ticket = useResourceSaveStore.getState().begin(ID, { name: 'Next session' })
    refetch.resolve()
    expect(await outcome).toBe('discarded')
    expect(useResourceSaveStore.getState().pending[ID].edits).toEqual([
      { token: ticket, patch: { name: 'Next session' } },
    ])
    expect(useResourceSaveStore.getState().notices).toEqual([])
  })
})

describe('startOptimisticEdit — a failed refetch never breaks the rollback (FE-003j, t_70373f4b)', () => {
  it('rejected PATCH + rejected refetch: still rolled back, notice kept, resolves "failed"', async () => {
    vi.spyOn(queryClient, 'invalidateQueries').mockRejectedValue(new Error('offline'))
    const outcome = await start(async () => {
      throw httpError(403)
    })
    expect(outcome).toBe('failed')
    expect(useResourceSaveStore.getState().pending[ID]).toBeUndefined()
    expect(useResourceSaveStore.getState().notices).toEqual([
      expect.objectContaining({ resourceId: ID, message: EDIT_MESSAGES.forbidden('GitHub') }),
    ])
  })

  it('saved PATCH + rejected refetch: resolves "saved" and drops the overlay', async () => {
    vi.spyOn(queryClient, 'invalidateQueries').mockRejectedValue(new Error('offline'))
    expect(await start(async () => ({}))).toBe('saved')
    expect(useResourceSaveStore.getState().pending[ID]).toBeUndefined()
    expect(useResourceSaveStore.getState().notices).toEqual([])
  })

  it('the rollback shows the server row again: overlayRow no longer applies the patch', async () => {
    const row = { id: ID, name: 'GitHub', folderId: null }
    const request = deferred<unknown>()
    const outcome = start(() => request.promise)
    expect(overlayRow(row, useResourceSaveStore.getState().pending)).toEqual({
      ...row,
      name: 'GitLab',
      pendingSave: true,
    })
    request.reject(httpError(400))
    await outcome
    expect(overlayRow(row, useResourceSaveStore.getState().pending)).toBe(row)
  })
})
