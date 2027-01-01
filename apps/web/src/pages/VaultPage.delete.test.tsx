/** @license
 * VaultPage — deleting an entry updates the vault without a reload
 * (t_21e1cd4b, acceptance criteria 2 and 3).
 *
 * The real route table and shell, behind RequireAuth, over a small stateful
 * API stub: GET /resources honours `filter[search]` and `filter[tag]`, DELETE
 * removes the row server-side. Checked:
 *   - from the detail window: the row leaves the list, the count drops, the
 *     "… was deleted." status is announced (polite live region, present before
 *     the text), the focus lands on the page heading;
 *   - with a search term and with a tag filter active, the same (the filtered
 *     count included), and clearing the filter shows the entry is gone from
 *     the whole vault too;
 *   - from the edit form: back on /vault with the announcement, row gone;
 *   - cancelling deletes nothing.
 *
 * AR-4: synthetic data only.
 */

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { encryptResourceSecret } from '@password-manager/crypto/client'
import { buildRoutes } from '../routes'
import { authenticatedTestSession } from '../auth/testSession'
import { useResourceSaveStore } from '../stores/resourceSaveStore'

const MAIL = '3c9d8e7f-6a5b-4c3d-9e2f-1a0b9c8d7e6f'
const WIKI = '4d0e9f8a-7b6c-4d5e-8f3a-2b1c0d9e8f7a'
const MAP = '5e1f0a9b-8c7d-4e6f-9a4b-3c2d1e0f9a8b'
const TAG = '6f2a1b0c-9d8e-4f7a-8b5c-4d3e2f1a0b9c'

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
      header: { id: 'h', status: 'success', servertime: '', action: 'x', code: 200 },
      body,
    }),
  } as unknown as Response
}

interface Row {
  id: string
  name: string
  username: string | null
  uri: string | null
  description: null
  type: string
  secretCiphertext: string
  secretIv: string
  secretTag: string
  folderId: null
  tagIds: string[]
  createdAt: string
  updatedAt: string
}

let server: Row[]
let deletes: string[]

async function row(id: string, name: string, tagIds: string[] = []): Promise<Row> {
  const blob = await encryptResourceSecret(vaultKey, id, { v: 1, password: `pw-${name}` })
  return {
    id,
    name,
    username: `${name.toLowerCase()}-user`,
    uri: `https://${name.toLowerCase()}.example.test`,
    description: null,
    type: 'username-password-uri',
    secretCiphertext: blob.ciphertext,
    secretIv: blob.iv,
    secretTag: blob.tag,
    folderId: null,
    tagIds,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
  }
}

function list(data: unknown[]) {
  return ok({ data, pagination: { page: 1, perPage: 100 } })
}

async function api(input: string, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? 'GET'
  const url = new URL(String(input), 'http://app.example.test')
  const path = url.pathname.replace(/^\/api\/v1/, '')
  if (path === '/folders') return list([])
  if (path === '/tags') return list([{ id: TAG, name: 'work', color: null }])
  const one = /^\/resources\/([0-9a-f-]{36})$/.exec(path)
  if (one) {
    const found = server.find((r) => r.id === one[1])
    if (method === 'DELETE') {
      deletes.push(one[1])
      server = server.filter((r) => r.id !== one[1])
    }
    return found ? ok(method === 'DELETE' ? {} : found) : ok({})
  }
  if (path === '/resources') {
    const search = url.searchParams.get('filter[search]')?.toLowerCase() ?? ''
    const tag = url.searchParams.get('filter[tag]')
    return list(
      server.filter(
        (r) =>
          (!search || r.name.toLowerCase().includes(search)) && (!tag || r.tagIds.includes(tag)),
      ),
    )
  }
  throw new Error(`unrouted ${method} ${path}`)
}

function renderApp(initial = '/vault') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  })
  const router = createMemoryRouter(
    buildRoutes({ initialSession: { ...authenticatedTestSession(), vaultKey } }),
    { initialEntries: [initial] },
  )
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router }
}

beforeEach(async () => {
  server = [await row(MAIL, 'Mail', [TAG]), await row(MAP, 'Maps', [TAG]), await row(WIKI, 'Wiki')]
  deletes = []
  vi.stubGlobal('fetch', vi.fn(api))
  useResourceSaveStore.getState().reset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const count = () => document.querySelector('.vault-count') as HTMLElement
const status = () => document.querySelector('.vault-status') as HTMLElement
const rowNames = () =>
  screen.queryAllByRole('link', { name: /^Open / }).map((a) => a.textContent ?? '')

async function deleteFromDetail(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole('button', { name: `View ${name}` }))
  const dialog = await screen.findByRole('dialog', { name })
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
  const confirm = screen.getByRole('alertdialog', { name: `Delete “${name}”?` })
  await user.click(within(confirm).getByRole('button', { name: 'Delete' }))
}

describe('VaultPage — delete from the detail window', () => {
  it('removes the row, updates the count, announces, and focuses the heading', async () => {
    renderApp()
    const user = userEvent.setup()
    await waitFor(() => expect(count()).toHaveTextContent('3 resources'))
    // The live region is on the page, empty, before any delete.
    expect(status()).toHaveAttribute('role', 'status')
    expect(status()).toHaveAttribute('aria-live', 'polite')
    expect(status()).toBeEmptyDOMElement()

    await deleteFromDetail(user, 'Mail')

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await waitFor(() => expect(rowNames()).toEqual(['Maps', 'Wiki']))
    await waitFor(() => expect(count()).toHaveTextContent('2 resources'))
    expect(status()).toHaveTextContent('“Mail” was deleted.')
    expect(screen.getByRole('heading', { level: 1, name: 'Vault' })).toHaveFocus()
    expect(deletes).toEqual([MAIL])
  })

  it('with a search term: gone from the results, and from the whole vault once cleared', async () => {
    renderApp()
    const user = userEvent.setup()
    await waitFor(() => expect(count()).toHaveTextContent('3 resources'))
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'ma')
    await waitFor(() => expect(count()).toHaveTextContent('2 resources matching “ma”'))

    await deleteFromDetail(user, 'Maps')

    await waitFor(() => expect(count()).toHaveTextContent('1 resource matching “ma”'))
    expect(rowNames()).toEqual(['Mail'])
    await user.click(screen.getByRole('button', { name: 'Clear search' }))
    await waitFor(() => expect(count()).toHaveTextContent('2 resources'))
    expect(rowNames()).toEqual(['Mail', 'Wiki'])
  })

  it('with a tag filter: the filtered count drops too', async () => {
    renderApp(`/vault?tag=${TAG}`)
    const user = userEvent.setup()
    await waitFor(() => expect(count()).toHaveTextContent('2 resources tagged “work”'))

    await deleteFromDetail(user, 'Mail')

    await waitFor(() => expect(count()).toHaveTextContent('1 resource tagged “work”'))
    expect(rowNames()).toEqual(['Maps'])
  })

  it('Cancel deletes nothing', async () => {
    renderApp()
    const user = userEvent.setup()
    await waitFor(() => expect(count()).toHaveTextContent('3 resources'))
    await user.click(screen.getByRole('button', { name: 'View Wiki' }))
    const dialog = await screen.findByRole('dialog', { name: 'Wiki' })
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }),
    )
    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(deletes).toEqual([])
    expect(rowNames()).toEqual(['Mail', 'Maps', 'Wiki'])
    expect(status()).toBeEmptyDOMElement()
  })
})

describe('VaultPage — delete from the edit form', () => {
  it('returns to /vault, announces, and the row is gone', async () => {
    const { router } = renderApp()
    const user = userEvent.setup()
    await waitFor(() => expect(count()).toHaveTextContent('3 resources'))
    await user.click(screen.getByRole('link', { name: 'Edit Wiki' }))
    await waitFor(() => expect(screen.getByRole('textbox', { name: /^Name/ })).toHaveValue('Wiki'))
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
    )

    await waitFor(() => expect(router.state.location.pathname).toBe('/vault'))
    await waitFor(() => expect(status()).toHaveTextContent('“Wiki” was deleted.'))
    await waitFor(() => expect(count()).toHaveTextContent('2 resources'))
    expect(rowNames()).toEqual(['Mail', 'Maps'])
    expect(deletes).toEqual([WIKI])
    // Handed over once: the store no longer holds it.
    expect(useResourceSaveStore.getState().announcement).toBeNull()
  })
})
