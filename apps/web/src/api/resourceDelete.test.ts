/** @license
 * Unit tests for api/resourceDelete (t_21e1cd4b): the DELETE call, the fixed
 * error texts, and the cache update that makes a deleted entry disappear from
 * every list (vault, search, tag filter, Tags screen) without a reload.
 *
 * AR-4: synthetic data only.
 */

import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from './errors'
import {
  DELETE_MESSAGES,
  canDeleteResource,
  deleteResource,
  describeDeleteError,
  forgetDeletedResource,
} from './resourceDelete'

const ID = '0b6c3f9e-2d41-4c8a-9f1e-7a5b3c2d1e0f'
const OTHER = '6f1d2c3b-4a59-4e8d-8c7b-1a2b3c4d5e6f'

function http(status: number): ApiError {
  return new ApiError({ message: 'server says something', kind: 'http', httpStatus: status })
}

describe('deleteResource', () => {
  it('sends DELETE /resources/<id> and nothing else', async () => {
    const client = { delete: vi.fn(async () => ({})) }
    await deleteResource(client, ID)
    expect(client.delete).toHaveBeenCalledTimes(1)
    expect(client.delete).toHaveBeenCalledWith(`/resources/${ID}`)
  })

  it('encodes the id into the path', async () => {
    const client = { delete: vi.fn(async () => ({})) }
    await deleteResource(client, 'a/b?c')
    expect(client.delete).toHaveBeenCalledWith('/resources/a%2Fb%3Fc')
  })
})

describe('describeDeleteError', () => {
  it('403: no permission, nothing deleted', () => {
    expect(describeDeleteError(http(403), 'Mail')).toBe(DELETE_MESSAGES.forbidden('Mail'))
    expect(DELETE_MESSAGES.forbidden('Mail')).toBe(
      'You do not have permission to delete “Mail”. Nothing was deleted.',
    )
  })

  it('404: the entry no longer exists', () => {
    expect(describeDeleteError(http(404), 'Mail')).toBe(
      '“Mail” no longer exists. It may have been deleted elsewhere.',
    )
  })

  it('another 4xx: failed, nothing deleted', () => {
    expect(describeDeleteError(http(400), 'Mail')).toBe(DELETE_MESSAGES.failed('Mail'))
    expect(describeDeleteError(http(409), 'Mail')).toBe(DELETE_MESSAGES.failed('Mail'))
  })

  it('network, 5xx, envelope or unknown throw: unconfirmed (may have been deleted)', () => {
    const unconfirmed = DELETE_MESSAGES.unconfirmed('Mail')
    expect(describeDeleteError(http(500), 'Mail')).toBe(unconfirmed)
    expect(describeDeleteError(http(503), 'Mail')).toBe(unconfirmed)
    expect(describeDeleteError(new ApiError({ message: 'x', kind: 'network' }), 'Mail')).toBe(
      unconfirmed,
    )
    expect(
      describeDeleteError(
        new ApiError({ message: 'x', kind: 'envelope', httpStatus: 200 }),
        'Mail',
      ),
    ).toBe(unconfirmed)
    expect(describeDeleteError(new Error('boom'), 'Mail')).toBe(unconfirmed)
  })

  it('never echoes the server message', () => {
    for (const status of [400, 403, 404, 500]) {
      expect(describeDeleteError(http(status), 'Mail')).not.toContain('server says')
    }
  })
})

describe('canDeleteResource', () => {
  it('offers Delete for an entry that loaded, not before', () => {
    expect(canDeleteResource({ id: ID })).toBe(true)
    expect(canDeleteResource(null)).toBe(false)
    expect(canDeleteResource(undefined)).toBe(false)
  })
})

describe('forgetDeletedResource', () => {
  function client() {
    return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  }
  const rows = [
    { id: ID, name: 'Mail' },
    { id: OTHER, name: 'Wiki' },
  ]

  it('removes the entry from every cached resource list at once', async () => {
    const qc = client()
    qc.setQueryData(['resources', ''], { items: rows, complete: true })
    qc.setQueryData(['resources', 'ma'], { items: [rows[0]], complete: true })
    qc.setQueryData(['resources', '', { tag: 't1' }], { items: rows, complete: false })
    await forgetDeletedResource(qc, ID)
    expect(qc.getQueryData(['resources', ''])).toEqual({ items: [rows[1]], complete: true })
    expect(qc.getQueryData(['resources', 'ma'])).toEqual({ items: [], complete: true })
    // Other fields (the page-cap flag) are kept.
    expect(qc.getQueryData(['resources', '', { tag: 't1' }])).toEqual({
      items: [rows[1]],
      complete: false,
    })
  })

  it('leaves a list without the entry untouched (same object)', async () => {
    const qc = client()
    const other = { items: [rows[1]], complete: true }
    qc.setQueryData(['resources', 'wi'], other)
    await forgetDeletedResource(qc, ID)
    expect(qc.getQueryData(['resources', 'wi'])).toBe(other)
  })

  it('refetches the active lists (count and rows from the server)', async () => {
    const qc = client()
    const queryFn = vi.fn(async () => ({ items: [rows[1]], complete: true }))
    qc.setQueryData(['resources', ''], { items: rows, complete: true })
    const observer = new QueryObserver(qc, {
      queryKey: ['resources', ''],
      queryFn,
      staleTime: Infinity,
    })
    const unsubscribe = observer.subscribe(() => {})
    expect(queryFn).not.toHaveBeenCalled()
    await forgetDeletedResource(qc, ID)
    expect(queryFn).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it("marks the entry's own reads stale without refetching them (no GET of a deleted id)", async () => {
    const qc = client()
    const metaFn = vi.fn(async () => ({ id: ID }))
    const formFn = vi.fn(async () => ({ name: 'Mail' }))
    await qc.fetchQuery({ queryKey: ['resource-metadata', ID], queryFn: metaFn })
    await qc.fetchQuery({ queryKey: ['resource-form', 'resource', ID], queryFn: formFn })
    await qc.fetchQuery({ queryKey: ['resource-metadata', OTHER], queryFn: metaFn })
    metaFn.mockClear()
    formFn.mockClear()
    await forgetDeletedResource(qc, ID)
    expect(qc.getQueryState(['resource-metadata', ID])?.isInvalidated).toBe(true)
    expect(qc.getQueryState(['resource-form', 'resource', ID])?.isInvalidated).toBe(true)
    expect(qc.getQueryState(['resource-metadata', OTHER])?.isInvalidated).toBe(false)
    expect(metaFn).not.toHaveBeenCalled()
    expect(formFn).not.toHaveBeenCalled()
  })

  it('never rejects, even when a refetch fails', async () => {
    const qc = client()
    vi.spyOn(qc, 'invalidateQueries').mockImplementation(async (filters) => {
      if ((filters?.queryKey as unknown[] | undefined)?.[0] === 'resources') throw new Error('x')
    })
    await expect(forgetDeletedResource(qc, ID)).resolves.toBeUndefined()
  })
})
