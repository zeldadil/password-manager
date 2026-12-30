/** @fileoverview Integration: folder created on /folders → resource moved into
 * it from the resource form → the vault list shows the folder (t_37fc5ece).
 *
 * One real route table, one query cache, one stateful fake API for the whole
 * journey — the screens only share what the app itself shares (the cache and
 * the server), exactly as in a session.
 */

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRoutes } from '../routes'
import { authenticatedTestSession } from '../auth/testSession'
import { EDIT_MESSAGES } from '../api/optimisticEdit'
import { useResourceSaveStore } from '../stores/resourceSaveStore'

const RESOURCE_ID = '3f2b8c1d-6a4e-4b7f-9c2d-1e0a5b6c7d8e'

interface Recorded {
  method: string
  path: string
  body: unknown
}

let folders: Array<{ id: string; name: string; parentId: string | null }>
let resource: Record<string, unknown>
let recorded: Recorded[]
let refusePatch: boolean

function envelope(body: unknown, status = 200): Response {
  return {
    ok: true,
    status,
    json: async () => ({
      header: { id: 'h', status: 'success', servertime: '', action: 'X', code: status },
      body,
    }),
  } as unknown as Response
}

function failure(status: number, message: string): Response {
  return {
    ok: false,
    status,
    json: async () => ({
      header: { id: 'h', status: 'error', servertime: '', action: 'X', code: status, message },
      body: { errors: [{ code: 'E', field: '', message }] },
    }),
  } as unknown as Response
}

function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? 'GET'
  const path = String(input)
    .replace(/^\/api\/v1/, '')
    .replace(/\?.*$/, '')
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
  recorded.push({ method, path, body })
  const page = (data: unknown[]) => envelope({ data, pagination: { page: 1 } })

  if (method === 'GET' && path === '/folders') return Promise.resolve(page(folders))
  if (method === 'POST' && path === '/folders') {
    const created = { id: `f-${folders.length + 1}`, name: body.name, parentId: body.parentId }
    folders = [...folders, created]
    return Promise.resolve(envelope(created, 201))
  }
  if (method === 'GET' && path === '/tags') return Promise.resolve(page([]))
  if (method === 'GET' && path === '/resources') return Promise.resolve(page([resource]))
  if (path === `/resources/${RESOURCE_ID}`) {
    if (method === 'GET') return Promise.resolve(envelope(resource))
    if (method === 'PATCH') {
      if (refusePatch) return Promise.resolve(failure(403, 'Not allowed'))
      resource = { ...resource, ...body }
      return Promise.resolve(envelope(resource))
    }
  }
  return Promise.reject(new Error(`unrouted ${method} ${path}`))
}

function renderAt(path: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  })
  const router = createMemoryRouter(buildRoutes({ initialSession: authenticatedTestSession() }), {
    initialEntries: [path],
  })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

function vaultFolderCell(name: string) {
  const row = screen.getByRole('link', { name: `Open ${name}` }).closest('tr') as HTMLElement
  return row.querySelector('td[data-th="Folder"]') as HTMLElement
}

async function createFolderAndOpenResource(user: ReturnType<typeof userEvent.setup>) {
  const router = renderAt('/folders')
  await screen.findByText('No folders yet. Create one above.')
  await user.type(screen.getByLabelText('Folder name'), 'Banking')
  await user.click(screen.getByRole('button', { name: 'Create folder' }))
  await screen.findByRole('list', { name: 'Your folders' })

  await act(() => router.navigate(`/resources/${RESOURCE_ID}`))
  await screen.findByDisplayValue('Mail')
  const select = screen.getByLabelText('Folder') as HTMLSelectElement
  await waitFor(() =>
    expect(Array.from(select.options).map((o) => o.textContent)).toContain('Banking'),
  )
  return { router, select }
}

beforeEach(() => {
  folders = []
  refusePatch = false
  recorded = []
  resource = {
    id: RESOURCE_ID,
    name: 'Mail',
    username: 'synthetic-user',
    uri: 'https://mail.example.test',
    description: null,
    type: 'username-password-uri',
    secretCiphertext: 'AAAA',
    secretIv: 'AAAAAAAAAAAAAAAA',
    secretTag: 'AAAAAAAAAAAAAAAAAAAAAA==',
    folderId: null,
    tagIds: [],
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  }
  vi.stubGlobal('fetch', vi.fn(fakeFetch))
})

afterEach(() => {
  useResourceSaveStore.getState().reset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('folders → move a resource → vault list (t_37fc5ece)', () => {
  it('a folder created on /folders is offered by the form; saving PATCHes only folderId and the vault shows it', async () => {
    const user = userEvent.setup()
    await createFolderAndOpenResource(user)
    await user.selectOptions(screen.getByLabelText('Folder'), 'Banking')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await screen.findByRole('heading', { level: 1, name: 'Vault' })
    await waitFor(() => expect(vaultFolderCell('Mail')).toHaveTextContent('Banking'))
    const patches = recorded.filter((r) => r.method === 'PATCH')
    expect(patches).toEqual([
      { method: 'PATCH', path: `/resources/${RESOURCE_ID}`, body: { folderId: 'f-1' } },
    ])
    // The sidebar tree shows the new folder too.
    expect(
      within(screen.getByRole('complementary')).getByRole('tree', { name: 'Folders' }),
    ).toHaveTextContent('Banking')
  })

  it('negative: a refused move is rolled back — the vault shows no folder for the resource', async () => {
    refusePatch = true
    const user = userEvent.setup()
    await createFolderAndOpenResource(user)
    await user.selectOptions(screen.getByLabelText('Folder'), 'Banking')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await screen.findByRole('heading', { level: 1, name: 'Vault' })
    // The rollback is reported, then the row shows the server's state again.
    expect(await screen.findByText(EDIT_MESSAGES.forbidden('Mail'))).toBeInTheDocument()
    expect(recorded.filter((r) => r.method === 'PATCH')).toHaveLength(1)
    await waitFor(() => expect(vaultFolderCell('Mail')).not.toHaveTextContent('Banking'))
    expect(resource.folderId).toBeNull()
  })
})
