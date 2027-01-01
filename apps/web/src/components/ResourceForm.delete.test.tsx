/** @license
 * ResourceForm — delete the entry from the edit form (t_21e1cd4b).
 *
 * Covers: Delete is offered in edit mode only (never on create), in the danger
 * style; cancelling the confirmation sends nothing and keeps what was typed;
 * confirming sends one DELETE /resources/:id, queues the announcement with the
 * stored name and returns to /vault; a 403 / 404 / network failure stays in the
 * confirmation and the form keeps every typed value.
 *
 * Only the HTTP layer is a stub. AR-4: synthetic data only.
 */

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, Outlet, RouterProvider, useLocation } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { encryptResourceSecret } from '@password-manager/crypto/client'
import { SessionProvider } from '../auth/SessionProvider'
import { authenticatedTestSession } from '../auth/testSession'
import { formatViolations, runAxe } from '../a11y/axe'
import { DELETE_MESSAGES } from '../api/resourceDelete'
import { useResourceSaveStore } from '../stores/resourceSaveStore'
import ResourceForm from './ResourceForm'

const RESOURCE_ID = '0b6c3f9e-2d41-4c8a-9f1e-7a5b3c2d1e0f'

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

interface Call {
  method: string
  path: string
}
let calls: Call[]
let deleteReply: () => Response | Promise<Response>

async function storedDto() {
  const blob = await encryptResourceSecret(vaultKey, RESOURCE_ID, { v: 1, password: 'old-pw-5q' })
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
    folderId: null,
    tagIds: [],
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-20T15:30:00.000Z',
  }
}

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>
}

function renderForm(resourceId?: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  })
  const page = (
    <main>
      <h1>{resourceId === undefined ? 'New resource' : 'Edit resource'}</h1>
      <ResourceForm resourceId={resourceId} />
    </main>
  )
  const router = createMemoryRouter(
    [
      {
        element: (
          <SessionProvider initialSession={{ ...authenticatedTestSession(), vaultKey }}>
            <QueryClientProvider client={queryClient}>
              <footer>
                <Where />
              </footer>
              <Outlet />
            </QueryClientProvider>
          </SessionProvider>
        ),
        children: [
          { path: '/resources/new', element: page },
          { path: '/resources/:id', element: page },
          { path: '/vault', element: <p>vault page</p> },
        ],
      },
    ],
    { initialEntries: [resourceId === undefined ? '/resources/new' : `/resources/${resourceId}`] },
  )
  render(<RouterProvider router={router} />)
  return { queryClient }
}

beforeEach(async () => {
  calls = []
  deleteReply = () => ok({})
  const stored = await storedDto()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      const path = String(input)
        .replace(/^\/api\/v1/, '')
        .replace(/\?.*$/, '')
      calls.push({ method, path })
      if (method === 'DELETE') return deleteReply()
      if (path === '/folders' || path === '/tags') {
        return ok({ data: [], pagination: { page: 1, perPage: 100 } })
      }
      return ok(stored)
    }),
  )
  useResourceSaveStore.getState().reset()
  document.title = 'Form delete test'
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function writes(): Call[] {
  return calls.filter((c) => c.method !== 'GET')
}

async function openEdit() {
  renderForm(RESOURCE_ID)
  const name = await screen.findByRole('textbox', { name: /^Name/ })
  await waitFor(() => expect(name).toHaveValue('GitHub'))
  return { user: userEvent.setup(), name }
}

describe('ResourceForm — Delete button', () => {
  it('is offered in edit mode, in the danger style', async () => {
    await openEdit()
    const del = screen.getByRole('button', { name: 'Delete' })
    expect(del).toHaveClass('btn', 'btn--danger')
    expect(del).toHaveAttribute('aria-haspopup', 'dialog')
    // It never submits the form.
    expect(del).toHaveAttribute('type', 'button')
  })

  it('is not offered on create', async () => {
    renderForm()
    await screen.findByRole('button', { name: 'Create resource' })
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
  })

  it('is not offered when the entry does not exist', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) =>
        String(input).includes(RESOURCE_ID)
          ? fail(404)
          : ok({ data: [], pagination: { page: 1, perPage: 100 } }),
      ),
    )
    renderForm(RESOURCE_ID)
    await screen.findByText('Resource not found.')
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
  })
})

describe('ResourceForm — confirmation', () => {
  it('names the stored entry, not a rename being typed; axe clean', async () => {
    const { user, name } = await openEdit()
    await user.clear(name)
    await user.type(name, 'Renamed')
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    const confirm = screen.getByRole('alertdialog', { name: 'Delete “GitHub”?' })
    expect(within(confirm).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    const results = await runAxe()
    expect(results.violations, formatViolations(results)).toEqual([])
    expect(results.incomplete.map((r) => r.id)).toEqual([])
  })

  it('Escape cancels: nothing sent, typed values kept, focus back on Delete', async () => {
    const { user, name } = await openEdit()
    await user.clear(name)
    await user.type(name, 'Renamed')
    const del = screen.getByRole('button', { name: 'Delete' })
    await user.click(del)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(name).toHaveValue('Renamed')
    expect(del).toHaveFocus()
    expect(writes()).toEqual([])
    expect(screen.getByTestId('where')).toHaveTextContent(`/resources/${RESOURCE_ID}`)
  })

  it('Enter in the confirmation does not submit the form', async () => {
    const { user } = await openEdit()
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    // Focus is on Cancel: Enter activates Cancel only.
    await user.keyboard('{Enter}')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(writes()).toEqual([])
  })
})

describe('ResourceForm — confirmed delete', () => {
  it('sends one DELETE, announces with the stored name and returns to /vault', async () => {
    const { user, name } = await openEdit()
    await user.clear(name)
    await user.type(name, 'Renamed')
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
    )
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/vault'))
    expect(writes()).toEqual([{ method: 'DELETE', path: `/resources/${RESOURCE_ID}` }])
    expect(useResourceSaveStore.getState().announcement).toBe(DELETE_MESSAGES.deleted('GitHub'))
  })

  it.each([
    [403, DELETE_MESSAGES.forbidden('GitHub')],
    [404, DELETE_MESSAGES.gone('GitHub')],
    [500, DELETE_MESSAGES.unconfirmed('GitHub')],
  ])('a %i stays on the form with its message; typed values are kept', async (status, msg) => {
    deleteReply = () => fail(status)
    const { user, name } = await openEdit()
    await user.clear(name)
    await user.type(name, 'Renamed')
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    const confirm = screen.getByRole('alertdialog')
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }))
    expect(await within(confirm).findByRole('alert')).toHaveTextContent(msg)
    expect(screen.getByTestId('where')).toHaveTextContent(`/resources/${RESOURCE_ID}`)
    expect(useResourceSaveStore.getState().announcement).toBeNull()
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    expect(name).toHaveValue('Renamed')
  })

  it('a network failure is shown without leaving the form', async () => {
    deleteReply = () => Promise.reject(new TypeError('Failed to fetch'))
    const { user } = await openEdit()
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    const confirm = screen.getByRole('alertdialog')
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }))
    expect(await within(confirm).findByRole('alert')).toHaveTextContent(
      DELETE_MESSAGES.unconfirmed('GitHub'),
    )
    expect(screen.getByTestId('where')).toHaveTextContent(`/resources/${RESOURCE_ID}`)
  })
})
