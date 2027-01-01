/** @license
 * ResourceDetailModal — delete the entry from the detail window (t_21e1cd4b).
 *
 * Covers: the Delete button (danger style) appears once the entry has loaded;
 * it opens the confirmation over the window; Escape closes only the
 * confirmation; cancelling sends nothing; confirming sends exactly one
 * DELETE /resources/:id, queues the "… was deleted." announcement, calls
 * `onDeleted` (not `onClose`) and drops any revealed password; a 403 / 404 /
 * network failure stays in the confirmation and the window keeps its state.
 *
 * Only the HTTP layer is a stub. AR-4: synthetic data only.
 */

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { encryptResourceSecret } from '@password-manager/crypto/client'
import { SessionProvider, useSession } from '../auth/SessionProvider'
import { authenticatedTestSession } from '../auth/testSession'
import { formatViolations, runAxe } from '../a11y/axe'
import { DELETE_MESSAGES } from '../api/resourceDelete'
import { useResourceSaveStore } from '../stores/resourceSaveStore'
import ResourceDetailModal from './ResourceDetailModal'

const RESOURCE_ID = '0b6c3f9e-2d41-4c8a-9f1e-7a5b3c2d1e0f'
const PLAIN_PW = 'Synth-pw-d3l9'

let vaultKey: CryptoKey

beforeAll(async () => {
  vaultKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
})

function ok(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      header: { id: 'h', status: 'success', servertime: '', action: 'X', code: 200 },
      body,
    }),
  } as unknown as Response
}

function fail(status: number): Response {
  return {
    ok: false,
    status,
    json: async () => ({
      header: { id: 'h', status: 'error', servertime: '', action: 'X', code: status, message: 'm' },
      body: { errors: [{ code: 'E', field: '', message: 'm' }] },
    }),
  } as unknown as Response
}

async function dto() {
  const blob = await encryptResourceSecret(vaultKey, RESOURCE_ID, { v: 1, password: PLAIN_PW })
  return {
    id: RESOURCE_ID,
    name: 'GitHub',
    username: 'octo-user',
    uri: 'https://git.example.test/login',
    description: null,
    type: 'username-password-uri',
    secretCiphertext: blob.ciphertext,
    secretIv: blob.iv,
    secretTag: blob.tag,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-20T15:30:00.000Z',
  }
}

interface Call {
  method: string
  url: string
}
let calls: Call[]
/** What DELETE answers, in order (the last one repeats). */
let deleteReplies: Array<() => Response | Promise<Response>>

function LockButton() {
  const { clear } = useSession()
  return (
    <button type="button" onClick={clear}>
      test-lock
    </button>
  )
}

function renderModal(props: { onDeleted?: () => void } = {}) {
  const onClose = vi.fn()
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  })
  const session = { ...authenticatedTestSession(), vaultKey }
  const router = createMemoryRouter(
    [
      {
        path: '/vault',
        element: (
          <SessionProvider initialSession={session}>
            <QueryClientProvider client={queryClient}>
              <main>
                <h1>Vault</h1>
                <LockButton />
                <ResourceDetailModal
                  resourceId={RESOURCE_ID}
                  onClose={onClose}
                  onDeleted={props.onDeleted}
                />
              </main>
            </QueryClientProvider>
          </SessionProvider>
        ),
      },
    ],
    { initialEntries: ['/vault'] },
  )
  render(<RouterProvider router={router} />)
  return { onClose, queryClient }
}

beforeEach(async () => {
  calls = []
  deleteReplies = [() => ok({})]
  const resource = await dto()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      calls.push({ method, url: String(input) })
      if (method === 'DELETE') {
        const reply = deleteReplies.length > 1 ? deleteReplies.shift()! : deleteReplies[0]
        return reply()
      }
      return ok(resource)
    }),
  )
  useResourceSaveStore.getState().reset()
  document.title = 'Detail delete test'
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function deletes(): Call[] {
  return calls.filter((c) => c.method === 'DELETE')
}

async function openDetail(props: { onDeleted?: () => void } = {}) {
  const utils = renderModal(props)
  const dialog = await screen.findByRole('dialog', { name: 'GitHub' })
  return { ...utils, dialog, user: userEvent.setup() }
}

describe('ResourceDetailModal — Delete button', () => {
  it('appears once the entry has loaded, in the danger style, announcing a dialog', async () => {
    const { dialog } = await openDetail()
    const del = within(dialog).getByRole('button', { name: 'Delete' })
    expect(del).toHaveClass('btn', 'btn--danger')
    expect(del).toHaveAttribute('aria-haspopup', 'dialog')
  })

  it('is not offered while loading, nor when the entry could not be loaded', async () => {
    let release!: (r: Response) => void
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((res) => (release = res))),
    )
    renderModal()
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('status')).toHaveTextContent('Loading resource…')
    expect(within(dialog).queryByRole('button', { name: 'Delete' })).toBeNull()
    await act(async () => release(fail(500)))
    await within(dialog).findByText('Could not load this resource.')
    expect(within(dialog).queryByRole('button', { name: 'Delete' })).toBeNull()
  })
})

describe('ResourceDetailModal — confirmation', () => {
  it('opens over the window, names the entry, and makes the window inert', async () => {
    const { dialog, user } = await openDetail()
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    const confirm = screen.getByRole('alertdialog', { name: 'Delete “GitHub”?' })
    expect(confirm).toHaveAccessibleDescription(/The entry “GitHub” and its password/)
    expect(within(confirm).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    expect(dialog).toHaveAttribute('inert')
    // Drawn hidden behind it (CSS), so only one dialog is on screen.
    expect(dialog.parentElement).toHaveClass('resource-detail-overlay--behind')
    const results = await runAxe()
    expect(results.violations, formatViolations(results)).toEqual([])
    expect(results.incomplete.map((r) => r.id)).toEqual([])
  })

  it('Escape closes the confirmation only; the window stays, nothing is sent', async () => {
    const { dialog, user, onClose } = await openDetail()
    const del = within(dialog).getByRole('button', { name: 'Delete' })
    await user.click(del)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'GitHub' })).toBe(dialog)
    expect(dialog).not.toHaveAttribute('inert')
    expect(dialog.parentElement).not.toHaveClass('resource-detail-overlay--behind')
    expect(onClose).not.toHaveBeenCalled()
    expect(del).toHaveFocus()
    expect(deletes()).toEqual([])
    // A second Escape closes the window as before.
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('an Escape that does not come from the confirmation (focus on the body) closes nothing', async () => {
    const { dialog, user, onClose } = await openDetail()
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    act(() => (document.activeElement as HTMLElement).blur())
    expect(document.activeElement).toBe(document.body)
    await user.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })

  it('Cancel sends nothing and keeps a revealed password on screen', async () => {
    const { dialog, user } = await openDetail()
    await user.click(within(dialog).getByRole('button', { name: 'Reveal password' }))
    await within(dialog).findByText(PLAIN_PW)
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }),
    )
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(within(dialog).getByText(PLAIN_PW)).toBeInTheDocument()
    expect(deletes()).toEqual([])
  })
})

describe('ResourceDetailModal — confirmed delete', () => {
  it('sends one DELETE, announces, calls onDeleted (not onClose), drops the plaintext', async () => {
    const onDeleted = vi.fn()
    const { dialog, user, onClose } = await openDetail({ onDeleted })
    await user.click(within(dialog).getByRole('button', { name: 'Reveal password' }))
    await within(dialog).findByText(PLAIN_PW)
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
    )
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1))
    expect(onClose).not.toHaveBeenCalled()
    expect(deletes()).toEqual([{ method: 'DELETE', url: `/api/v1/resources/${RESOURCE_ID}` }])
    expect(useResourceSaveStore.getState().announcement).toBe(DELETE_MESSAGES.deleted('GitHub'))
    expect(document.body.textContent).not.toContain(PLAIN_PW)
    // No read of the deleted entry after the DELETE.
    const afterDelete = calls.slice(calls.findIndex((c) => c.method === 'DELETE') + 1)
    expect(afterDelete.filter((c) => c.url.includes(RESOURCE_ID))).toEqual([])
  })

  it('without onDeleted, closes through onClose', async () => {
    const { dialog, user, onClose } = await openDetail()
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
    )
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it.each([
    [403, DELETE_MESSAGES.forbidden('GitHub')],
    [404, DELETE_MESSAGES.gone('GitHub')],
    [502, DELETE_MESSAGES.unconfirmed('GitHub')],
  ])(
    'a %i is shown in the confirmation; the window and its state are kept',
    async (status, msg) => {
      deleteReplies = [() => fail(status)]
      const onDeleted = vi.fn()
      const { dialog, user, onClose } = await openDetail({ onDeleted })
      await user.click(within(dialog).getByRole('button', { name: 'Reveal password' }))
      await within(dialog).findByText(PLAIN_PW)
      await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
      const confirm = screen.getByRole('alertdialog')
      await user.click(within(confirm).getByRole('button', { name: 'Delete' }))
      expect(await within(confirm).findByRole('alert')).toHaveTextContent(msg)
      expect(onDeleted).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()
      expect(useResourceSaveStore.getState().announcement).toBeNull()
      // Cancel: back to the window as it was, revealed password included.
      await user.click(within(confirm).getByRole('button', { name: 'Cancel' }))
      expect(within(dialog).getByText(PLAIN_PW)).toBeInTheDocument()
    },
  )

  it('a network failure is shown too (no reply)', async () => {
    deleteReplies = [() => Promise.reject(new TypeError('Failed to fetch'))]
    const { dialog, user } = await openDetail()
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    const confirm = screen.getByRole('alertdialog')
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }))
    expect(await within(confirm).findByRole('alert')).toHaveTextContent(
      DELETE_MESSAGES.unconfirmed('GitHub'),
    )
  })

  it('a session that ended while the DELETE ran announces nothing (SEC-001 D6)', async () => {
    let answer!: (r: Response) => void
    deleteReplies = [() => new Promise<Response>((res) => (answer = res))]
    const onDeleted = vi.fn()
    const { dialog, user } = await openDetail({ onDeleted })
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
    )
    await waitFor(() => expect(deletes()).toHaveLength(1))
    // Lock (the store is reset by the session's clear()).
    act(() => useResourceSaveStore.getState().reset())
    await act(async () => answer(ok({})))
    expect(useResourceSaveStore.getState().announcement).toBeNull()
    expect(onDeleted).not.toHaveBeenCalled()
  })
})
