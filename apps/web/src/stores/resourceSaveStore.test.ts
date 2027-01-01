/** @license
 * Unit tests for the optimistic-edit overlay store (FE-003i, t_c7258993).
 *
 * AR-4: synthetic data only.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { overlayRow, sanitizePatch, useResourceSaveStore } from './resourceSaveStore'

const ID = '0b6c3f9e-2d41-4c8a-9f1e-7a5b3c2d1e0f'
const ROW = { id: ID, name: 'GitHub', username: 'octo-user', uri: null, folderId: 'f-1' }

afterEach(() => {
  useResourceSaveStore.getState().reset()
})

describe('sanitizePatch', () => {
  it('keeps only the metadata fields, never a secret field', () => {
    const patch = sanitizePatch({
      name: 'GitLab',
      username: null,
      tagIds: ['t-1'],
      secretCiphertext: 'c',
      secretIv: 'i',
      secretTag: 't',
      password: 'pw-x',
      id: 'other',
    })
    expect(patch).toEqual({ name: 'GitLab', username: null, tagIds: ['t-1'] })
  })

  it('copies arrays so a later change to the caller value does not leak in', () => {
    const tagIds = ['t-1']
    const patch = sanitizePatch({ tagIds })
    tagIds.push('t-2')
    expect(patch.tagIds).toEqual(['t-1'])
  })
})

describe('useResourceSaveStore — pending edits', () => {
  it('begin() records the patch; overlayRow() shows it and marks the row pending', () => {
    useResourceSaveStore.getState().begin(ID, { name: 'GitLab' })
    const pending = useResourceSaveStore.getState().pending
    expect(overlayRow(ROW, pending)).toEqual({ ...ROW, name: 'GitLab', pendingSave: true })
  })

  it('overlayRow() returns the row unchanged when nothing is pending for it', () => {
    useResourceSaveStore.getState().begin('another-id', { name: 'X' })
    expect(overlayRow(ROW, useResourceSaveStore.getState().pending)).toBe(ROW)
  })

  it('begin() stores a sanitized patch only', () => {
    useResourceSaveStore
      .getState()
      .begin(ID, { name: 'GitLab', secretCiphertext: 'c', password: 'pw-x' } as never)
    expect(useResourceSaveStore.getState().pending[ID].patch).toEqual({ name: 'GitLab' })
  })

  it('settle() with the matching token removes the overlay (rollback / done)', () => {
    const ticket = useResourceSaveStore.getState().begin(ID, { name: 'GitLab' })
    useResourceSaveStore.getState().settle(ID, ticket)
    expect(useResourceSaveStore.getState().pending[ID]).toBeUndefined()
    expect(overlayRow(ROW, useResourceSaveStore.getState().pending)).toBe(ROW)
  })

  it('a newer edit is not undone when an older one settles', () => {
    const first = useResourceSaveStore.getState().begin(ID, { name: 'First' })
    useResourceSaveStore.getState().begin(ID, { name: 'Second' })
    useResourceSaveStore.getState().settle(ID, first)
    expect(overlayRow(ROW, useResourceSaveStore.getState().pending).name).toBe('Second')
  })

  it('a newer edit keeps the fields of a still-pending older edit it does not change', () => {
    useResourceSaveStore.getState().begin(ID, { name: 'First' })
    useResourceSaveStore.getState().begin(ID, { username: 'new-user' })
    const row = overlayRow(ROW, useResourceSaveStore.getState().pending)
    expect(row.name).toBe('First')
    expect(row.username).toBe('new-user')
  })

  it('settle() drops only that edit’s own fields while another edit is in flight', () => {
    const first = useResourceSaveStore.getState().begin(ID, { name: 'First' })
    const second = useResourceSaveStore.getState().begin(ID, { username: 'new-user' })
    useResourceSaveStore.getState().settle(ID, first)
    expect(useResourceSaveStore.getState().pending[ID].patch).toEqual({ username: 'new-user' })
    useResourceSaveStore.getState().settle(ID, second)
    expect(useResourceSaveStore.getState().pending[ID]).toBeUndefined()
  })

  it('settling the newer edit first keeps the older edit’s fields shown', () => {
    const first = useResourceSaveStore.getState().begin(ID, { name: 'First' })
    const second = useResourceSaveStore.getState().begin(ID, { name: 'Second', uri: 'u' })
    useResourceSaveStore.getState().settle(ID, second)
    expect(useResourceSaveStore.getState().pending[ID].patch).toEqual({ name: 'First' })
    useResourceSaveStore.getState().settle(ID, first)
    expect(useResourceSaveStore.getState().pending[ID]).toBeUndefined()
  })

  it('settle() with an unknown token changes nothing', () => {
    useResourceSaveStore.getState().begin(ID, { name: 'First' })
    const before = useResourceSaveStore.getState().pending
    useResourceSaveStore.getState().settle(ID, -1)
    expect(useResourceSaveStore.getState().pending).toBe(before)
  })
})

describe('useResourceSaveStore — notices', () => {
  it('notify() adds a notice, dismiss() removes it', () => {
    useResourceSaveStore.getState().notify({
      resourceId: ID,
      resourceName: 'GitHub',
      message: 'Could not save',
      canEditAgain: true,
    })
    const [notice] = useResourceSaveStore.getState().notices
    expect(notice).toMatchObject({ resourceId: ID, message: 'Could not save', canEditAgain: true })
    useResourceSaveStore.getState().dismiss(notice.id)
    expect(useResourceSaveStore.getState().notices).toEqual([])
  })

  it('reset() drops every pending edit and notice (session end)', () => {
    useResourceSaveStore.getState().begin(ID, { name: 'GitLab' })
    useResourceSaveStore
      .getState()
      .notify({ resourceId: ID, resourceName: 'GitHub', message: 'm', canEditAgain: false })
    useResourceSaveStore.getState().reset()
    expect(useResourceSaveStore.getState().pending).toEqual({})
    expect(useResourceSaveStore.getState().notices).toEqual([])
  })

  it('reset() bumps the session generation (late answers of the ended session are ignored)', () => {
    const before = useResourceSaveStore.getState().generation
    useResourceSaveStore.getState().reset()
    expect(useResourceSaveStore.getState().generation).toBe(before + 1)
  })
})

describe('useResourceSaveStore — announcement (t_21e1cd4b)', () => {
  it('announce() sets it, clearAnnouncement() drops it', () => {
    expect(useResourceSaveStore.getState().announcement).toBeNull()
    useResourceSaveStore.getState().announce('“GitHub” was deleted.')
    expect(useResourceSaveStore.getState().announcement).toBe('“GitHub” was deleted.')
    useResourceSaveStore.getState().clearAnnouncement()
    expect(useResourceSaveStore.getState().announcement).toBeNull()
  })

  it('reset() drops it: the next session never hears about the last one (SEC-001 D6)', () => {
    useResourceSaveStore.getState().announce('“GitHub” was deleted.')
    useResourceSaveStore.getState().reset()
    expect(useResourceSaveStore.getState().announcement).toBeNull()
  })
})
