/** @fileoverview FoldersPage + sidebar FolderTree wired to the folder API (t_37fc5ece).
 *
 * Every test renders the real route table (RequireAuth → shell → page) against
 * a stateful fake API: POST / PATCH / DELETE /folders change what the next
 * GET /folders returns, so a test can tell "the screen re-read the server"
 * from "the screen kept a stale copy". The query cache starts empty, as in a
 * real session.
 */

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRoutes } from '../routes'
import { authenticatedTestSession } from '../auth/testSession'
import { FOLDER_MESSAGES } from '../hooks/useFolders'
import { createQueryClient } from '../queryClient'

interface FakeFolder {
  id: string
  name: string
  parentId: string | null
}

interface Recorded {
  method: string
  path: string
  body: unknown
}

let folders: FakeFolder[]
let recorded: Recorded[]
let nextId: number
/** Per-request overrides: `METHOD /path` → one-shot response. */
let overrides: Map<string, () => Response>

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

function dto(f: FakeFolder) {
  return {
    ...f,
    vaultId: 'vault-1',
    ownerId: 'user-1',
    description: null,
    icon: null,
    color: null,
    permissionMask: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    deleted: false,
  }
}

function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input)
  const method = init?.method ?? 'GET'
  const path = url.replace(/^\/api\/v1/, '').replace(/\?.*$/, '')
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
  recorded.push({ method, path, body })
  const override = overrides.get(`${method} ${path}`)
  if (override) {
    overrides.delete(`${method} ${path}`)
    return Promise.resolve(override())
  }
  const b = body as { name?: string; parentId?: string | null } | undefined
  if (method === 'GET' && path === '/folders') {
    return Promise.resolve(envelope({ data: folders.map(dto), pagination: { page: 1 } }))
  }
  if (method === 'POST' && path === '/folders') {
    const created = { id: `f-new-${nextId++}`, name: b?.name ?? '', parentId: b?.parentId ?? null }
    folders = [...folders, created]
    return Promise.resolve(envelope(dto(created), 201))
  }
  const match = /^\/folders\/([^/]+)$/.exec(path)
  if (match) {
    const id = decodeURIComponent(match[1])
    const existing = folders.find((f) => f.id === id)
    if (!existing) return Promise.resolve(failure(404, 'Folder not found'))
    if (method === 'PATCH') {
      const updated = { ...existing, ...b }
      folders = folders.map((f) => (f.id === id ? updated : f))
      return Promise.resolve(envelope(dto(updated)))
    }
    if (method === 'DELETE') {
      // BE-003d: children are promoted to the root, never cascade-deleted.
      folders = folders
        .filter((f) => f.id !== id)
        .map((f) => (f.parentId === id ? { ...f, parentId: null } : f))
      return Promise.resolve(envelope(dto({ ...existing })))
    }
  }
  if (method === 'GET' && (path === '/resources' || path === '/tags')) {
    return Promise.resolve(envelope({ data: [], pagination: { page: 1 } }))
  }
  return Promise.reject(new Error(`unrouted ${method} ${path}`))
}

function writes(): Recorded[] {
  return recorded.filter((r) => r.method !== 'GET')
}

function renderAt(
  path: string,
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  }),
) {
  const router = createMemoryRouter(buildRoutes({ initialSession: authenticatedTestSession() }), {
    initialEntries: [path],
  })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router, queryClient }
}

/** The folder list on the page (not the sidebar tree). */
function pageList() {
  return screen.getByRole('list', { name: 'Your folders' })
}

function sidebarTree() {
  return within(screen.getByRole('complementary')).queryByRole('tree', { name: 'Folders' })
}

beforeEach(() => {
  folders = [
    { id: 'f-work', name: 'Work', parentId: null },
    { id: 'f-infra', name: 'Infra', parentId: 'f-work' },
    { id: 'f-home', name: 'Home', parentId: null },
  ]
  recorded = []
  nextId = 1
  overrides = new Map()
  vi.stubGlobal('fetch', vi.fn(fakeFetch))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('FoldersPage — list', () => {
  it('loads every folder from GET /folders and labels each with its tree path', async () => {
    renderAt('/folders')
    expect(screen.getByRole('heading', { level: 1, name: 'Folders' })).toBeInTheDocument()
    const list = await screen.findByRole('list', { name: 'Your folders' })
    const labels = within(list)
      .getAllByRole('listitem')
      .map((li) => li.querySelector('.folders-page__path')?.textContent)
    expect(labels).toEqual(['Home', 'Work', 'Work / Infra'])
    expect(recorded).toContainEqual({ method: 'GET', path: '/folders', body: undefined })
  })

  it('re-reads the server on each visit, even with the app cache policy (staleTime 30 s)', async () => {
    // The sidebar loaded the list at sign-in; a folder then appears on the
    // server behind the app's back (another tab, the API). Opening the screen
    // must show it, not the sidebar's cached copy.
    const { router } = renderAt('/settings', createQueryClient())
    await waitFor(() => expect(sidebarTree()).not.toBeNull())
    folders = [...folders, { id: 'f-late', name: 'Late', parentId: null }]
    await act(() => router.navigate('/folders'))
    expect(await within(pageList()).findByText('Late')).toBeInTheDocument()
  })

  it('says so when the vault has no folder yet', async () => {
    folders = []
    renderAt('/folders')
    expect(await screen.findByText(FOLDER_MESSAGES.empty)).toBeInTheDocument()
  })

  it('shows a retryable error when the folders cannot be loaded', async () => {
    overrides.set('GET /folders', () => failure(500, 'boom'))
    const user = userEvent.setup()
    renderAt('/folders')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(FOLDER_MESSAGES.loadFailed)
    await user.click(within(alert).getByRole('button', { name: 'Retry loading folders' }))
    expect(await screen.findByRole('list', { name: 'Your folders' })).toBeInTheDocument()
  })
})

describe('FoldersPage — create', () => {
  it('creates a root folder: POST { name, parentId: null }, then the page and the sidebar show it', async () => {
    const user = userEvent.setup()
    renderAt('/folders')
    await screen.findByRole('list', { name: 'Your folders' })
    await user.type(screen.getByLabelText('Folder name'), '  Banking  ')
    await user.click(screen.getByRole('button', { name: 'Create folder' }))

    await waitFor(() => expect(within(pageList()).getByText('Banking')).toBeInTheDocument())
    expect(writes()).toEqual([
      { method: 'POST', path: '/folders', body: { name: 'Banking', parentId: null } },
    ])
    expect(within(sidebarTree()!).getByText('Banking')).toBeInTheDocument()
    // The form is ready for the next folder.
    expect(screen.getByLabelText('Folder name')).toHaveValue('')
  })

  it('creates a subfolder under the chosen parent', async () => {
    const user = userEvent.setup()
    renderAt('/folders')
    await screen.findByRole('list', { name: 'Your folders' })
    await user.type(screen.getByLabelText('Folder name'), 'Cloud')
    await user.selectOptions(screen.getByLabelText('Parent folder'), 'f-infra')
    await user.click(screen.getByRole('button', { name: 'Create folder' }))

    await waitFor(() =>
      expect(within(pageList()).getByText('Work / Infra / Cloud')).toBeInTheDocument(),
    )
    expect(writes()).toEqual([
      { method: 'POST', path: '/folders', body: { name: 'Cloud', parentId: 'f-infra' } },
    ])
  })

  it('negative: a blank name is refused on the field and nothing is sent', async () => {
    const user = userEvent.setup()
    renderAt('/folders')
    await screen.findByRole('list', { name: 'Your folders' })
    await user.type(screen.getByLabelText('Folder name'), '   ')
    await user.click(screen.getByRole('button', { name: 'Create folder' }))

    expect(await screen.findByText(FOLDER_MESSAGES.nameRequired)).toBeInTheDocument()
    expect(screen.getByLabelText('Folder name')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Folder name')).toHaveAccessibleDescription(
      FOLDER_MESSAGES.nameRequired,
    )
    expect(writes()).toEqual([])
  })

  it('negative: an API refusal is shown and the list is unchanged', async () => {
    overrides.set('POST /folders', () => failure(400, 'Parent folder not found'))
    const user = userEvent.setup()
    renderAt('/folders')
    await screen.findByRole('list', { name: 'Your folders' })
    await user.type(screen.getByLabelText('Folder name'), 'Orphan')
    await user.click(screen.getByRole('button', { name: 'Create folder' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Parent folder not found')
    expect(within(pageList()).queryByText('Orphan')).not.toBeInTheDocument()
    // The typed name is kept so the user can fix and retry.
    expect(screen.getByLabelText('Folder name')).toHaveValue('Orphan')
  })
})

describe('FoldersPage — rename', () => {
  it('renames a folder: PATCH { name }, then the page and the sidebar show the new name', async () => {
    const user = userEvent.setup()
    renderAt('/folders')
    await screen.findByRole('list', { name: 'Your folders' })
    await user.click(screen.getByRole('button', { name: 'Rename folder Home' }))
    const input = screen.getByLabelText('New name for Home')
    expect(input).toHaveValue('Home')
    await user.clear(input)
    await user.type(input, 'Personal')
    await user.click(screen.getByRole('button', { name: 'Save name' }))

    await waitFor(() => expect(within(pageList()).getByText('Personal')).toBeInTheDocument())
    expect(writes()).toEqual([
      { method: 'PATCH', path: '/folders/f-home', body: { name: 'Personal' } },
    ])
    expect(within(sidebarTree()!).getByText('Personal')).toBeInTheDocument()
    expect(within(sidebarTree()!).queryByText('Home')).not.toBeInTheDocument()
  })

  it('negative: a blank new name or Cancel sends nothing', async () => {
    const user = userEvent.setup()
    renderAt('/folders')
    await screen.findByRole('list', { name: 'Your folders' })
    await user.click(screen.getByRole('button', { name: 'Rename folder Home' }))
    await user.clear(screen.getByLabelText('New name for Home'))
    await user.click(screen.getByRole('button', { name: 'Save name' }))
    expect(await screen.findByText(FOLDER_MESSAGES.nameRequired)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByLabelText('New name for Home')).not.toBeInTheDocument()
    expect(within(pageList()).getByText('Home')).toBeInTheDocument()
    expect(writes()).toEqual([])
  })

  it('an unchanged name, even padded with spaces, closes the editor and sends nothing (FE-003j)', async () => {
    const user = userEvent.setup()
    renderAt('/folders')
    await screen.findByRole('list', { name: 'Your folders' })
    await user.click(screen.getByRole('button', { name: 'Rename folder Home' }))
    const input = screen.getByLabelText('New name for Home')
    await user.clear(input)
    await user.type(input, '  Home  ')
    await user.click(screen.getByRole('button', { name: 'Save name' }))

    expect(screen.queryByLabelText('New name for Home')).not.toBeInTheDocument()
    expect(writes()).toEqual([])
  })

  it('a padded new name is sent trimmed (FE-003j)', async () => {
    const user = userEvent.setup()
    renderAt('/folders')
    await screen.findByRole('list', { name: 'Your folders' })
    await user.click(screen.getByRole('button', { name: 'Rename folder Home' }))
    const input = screen.getByLabelText('New name for Home')
    await user.clear(input)
    await user.type(input, '  Personal ')
    await user.click(screen.getByRole('button', { name: 'Save name' }))

    await waitFor(() =>
      expect(writes()).toEqual([
        { method: 'PATCH', path: '/folders/f-home', body: { name: 'Personal' } },
      ]),
    )
  })

  it('negative: a refused rename keeps the editor open with the reason and the typed name (FE-003j)', async () => {
    overrides.set('PATCH /folders/f-home', () => failure(400, 'A folder with this name exists'))
    const user = userEvent.setup()
    renderAt('/folders')
    await screen.findByRole('list', { name: 'Your folders' })
    await user.click(screen.getByRole('button', { name: 'Rename folder Home' }))
    const input = screen.getByLabelText('New name for Home')
    await user.clear(input)
    await user.type(input, 'Work')
    await user.click(screen.getByRole('button', { name: 'Save name' }))

    expect(await screen.findByText('A folder with this name exists')).toBeInTheDocument()
    expect(screen.getByLabelText('New name for Home')).toHaveValue('Work')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(within(pageList()).getByText('Home')).toBeInTheDocument()
  })
})

describe('FoldersPage — delete', () => {
  it('deletes a folder after confirmation; its subfolder moves to the root', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    renderAt('/folders')
    await screen.findByRole('list', { name: 'Your folders' })
    await user.click(screen.getByRole('button', { name: 'Delete folder Work' }))

    expect(confirm).toHaveBeenCalledWith(FOLDER_MESSAGES.confirmDelete('Work'))
    await waitFor(() => expect(within(pageList()).queryByText('Work')).not.toBeInTheDocument())
    expect(writes()).toEqual([{ method: 'DELETE', path: '/folders/f-work', body: undefined }])
    // Re-read from the server: Infra is now a root folder.
    expect(within(pageList()).getByText('Infra')).toBeInTheDocument()
    expect(within(sidebarTree()!).queryByText('Work')).not.toBeInTheDocument()
  })

  it('negative: declining the confirmation sends nothing', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderAt('/folders')
    await screen.findByRole('list', { name: 'Your folders' })
    await user.click(screen.getByRole('button', { name: 'Delete folder Work' }))

    expect(within(pageList()).getByText('Work')).toBeInTheDocument()
    expect(writes()).toEqual([])
  })
})

describe('FoldersPage — move (t_76129850)', () => {
  it('"Move…" opens the destination dialog; one click + Move sends PATCH { parentId }', async () => {
    const user = userEvent.setup()
    renderAt('/folders')
    await screen.findByRole('list', { name: 'Your folders' })
    const opener = screen.getByRole('button', { name: 'Move folder Home' })
    expect(opener).toHaveTextContent('Move…')
    await user.click(opener)

    const dialog = screen.getByRole('dialog', { name: 'Move folder “Home”' })
    expect(writes()).toEqual([])
    await user.click(within(dialog).getByRole('radio', { name: 'Work / Infra' }))
    await user.click(within(dialog).getByRole('button', { name: 'Move' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(writes()).toEqual([
      { method: 'PATCH', path: '/folders/f-home', body: { parentId: 'f-infra' } },
    ])
    // Re-read from the server: the page and the sidebar show the new place.
    expect(await within(pageList()).findByText('Work / Infra / Home')).toBeInTheDocument()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Move folder Home' }))
  })

  it('keyboard only: Enter on Move…, arrows to the vault root, Enter', async () => {
    const user = userEvent.setup()
    renderAt('/folders')
    await screen.findByRole('list', { name: 'Your folders' })
    screen.getByRole('button', { name: 'Move folder Infra' }).focus()
    await user.keyboard('{Enter}')
    const dialog = screen.getByRole('dialog', { name: 'Move folder “Infra”' })
    expect(document.activeElement).toBe(
      within(dialog).getByRole('radio', { name: 'Work (current location)' }),
    )
    await user.keyboard('{ArrowUp}{ArrowUp}') // Home, then Vault root
    expect(within(dialog).getByRole('radio', { name: 'Vault root' })).toBeChecked()
    await user.keyboard('{Enter}')

    await waitFor(() =>
      expect(writes()).toEqual([
        { method: 'PATCH', path: '/folders/f-infra', body: { parentId: null } },
      ]),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('does not offer the folder itself or its descendants', async () => {
    const user = userEvent.setup()
    renderAt('/folders')
    await screen.findByRole('list', { name: 'Your folders' })
    await user.click(screen.getByRole('button', { name: 'Move folder Work' }))
    const dialog = screen.getByRole('dialog', { name: 'Move folder “Work”' })
    expect(
      within(dialog)
        .getAllByRole('radio')
        .map((r) => r.getAttribute('value')),
    ).toEqual(['', 'f-home'])
  })

  it('negative: a refused move is shown in the dialog, which stays open; the list is unchanged', async () => {
    overrides.set('PATCH /folders/f-home', () => failure(409, 'Folder move would create a cycle'))
    const user = userEvent.setup()
    renderAt('/folders')
    await screen.findByRole('list', { name: 'Your folders' })
    await user.click(screen.getByRole('button', { name: 'Move folder Home' }))
    const dialog = screen.getByRole('dialog', { name: 'Move folder “Home”' })
    await user.click(within(dialog).getByRole('radio', { name: 'Work' }))
    await user.click(within(dialog).getByRole('button', { name: 'Move' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Folder move would create a cycle',
    )
    expect(screen.getByRole('dialog')).toBe(dialog)
    expect(within(pageList()).getByText('Home')).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('sidebar FolderTree — wired to the folder API on every shell screen', () => {
  it('shows the vault folders on another screen (here /settings)', async () => {
    renderAt('/settings')
    await waitFor(() => expect(sidebarTree()).not.toBeNull())
    expect(within(sidebarTree()!).getByText('Work')).toBeInTheDocument()
    expect(within(sidebarTree()!).getByText('Home')).toBeInTheDocument()
  })

  it('renames from the context menu: PATCH { name }', async () => {
    const user = userEvent.setup()
    renderAt('/settings')
    await waitFor(() => expect(sidebarTree()).not.toBeNull())
    await user.pointer({ keys: '[MouseRight]', target: within(sidebarTree()!).getByText('Home') })
    await user.click(screen.getByRole('menuitem', { name: 'Rename…' }))
    const input = screen.getByLabelText('Name')
    await user.clear(input)
    await user.type(input, 'Family')
    await user.click(screen.getByRole('button', { name: 'Rename' }))

    await waitFor(() => expect(within(sidebarTree()!).getByText('Family')).toBeInTheDocument())
    expect(writes()).toEqual([
      { method: 'PATCH', path: '/folders/f-home', body: { name: 'Family' } },
    ])
  })

  it('"Create subfolder" creates the folder under the right-clicked one', async () => {
    const user = userEvent.setup()
    renderAt('/settings')
    await waitFor(() => expect(sidebarTree()).not.toBeNull())
    await user.pointer({ keys: '[MouseRight]', target: within(sidebarTree()!).getByText('Home') })
    await user.click(screen.getByRole('menuitem', { name: 'Create subfolder' }))
    const input = screen.getByLabelText('Name')
    await user.clear(input)
    await user.type(input, 'Kids')
    await user.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() =>
      expect(writes()).toEqual([
        { method: 'POST', path: '/folders', body: { name: 'Kids', parentId: 'f-home' } },
      ]),
    )
  })

  it('deletes from the context menu after confirmation', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    renderAt('/settings')
    await waitFor(() => expect(sidebarTree()).not.toBeNull())
    await user.pointer({ keys: '[MouseRight]', target: within(sidebarTree()!).getByText('Home') })
    await user.click(screen.getByRole('menuitem', { name: 'Delete…' }))

    await waitFor(() => expect(within(sidebarTree()!).queryByText('Home')).not.toBeInTheDocument())
    expect(writes()).toEqual([{ method: 'DELETE', path: '/folders/f-home', body: undefined }])
  })

  it('"Move…" from the context menu: dialog, then PATCH { parentId } (no immediate move to the root)', async () => {
    const user = userEvent.setup()
    renderAt('/settings')
    await waitFor(() => expect(sidebarTree()).not.toBeNull())
    await user.pointer({ keys: '[MouseRight]', target: within(sidebarTree()!).getByText('Home') })
    await user.click(screen.getByRole('menuitem', { name: 'Move…' }))
    const dialog = screen.getByRole('dialog', { name: 'Move folder “Home”' })
    expect(writes()).toEqual([])
    await user.click(within(dialog).getByRole('radio', { name: 'Work' }))
    await user.click(within(dialog).getByRole('button', { name: 'Move' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(writes()).toEqual([
      { method: 'PATCH', path: '/folders/f-home', body: { parentId: 'f-work' } },
    ])
    // The new parent is expanded and the moved folder has focus again.
    // (The re-read list can render after the dialog closed: focus follows the row.)
    await waitFor(() =>
      expect(within(sidebarTree()!).getByRole('treeitem', { name: 'Home' })).toHaveAttribute(
        'aria-level',
        '2',
      ),
    )
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(sidebarTree()!).getByRole('treeitem', { name: 'Home' }),
      ),
    )
  })

  it('negative: a refused sidebar move stays in the dialog, not in the sidebar alert', async () => {
    overrides.set('PATCH /folders/f-home', () => failure(403, 'Not allowed'))
    const user = userEvent.setup()
    renderAt('/settings')
    await waitFor(() => expect(sidebarTree()).not.toBeNull())
    await user.pointer({ keys: '[MouseRight]', target: within(sidebarTree()!).getByText('Home') })
    await user.click(screen.getByRole('menuitem', { name: 'Move…' }))
    const dialog = screen.getByRole('dialog', { name: 'Move folder “Home”' })
    await user.click(within(dialog).getByRole('radio', { name: 'Work' }))
    await user.click(within(dialog).getByRole('button', { name: 'Move' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Not allowed')
    // The dialog lives in the sidebar's DOM; the sidebar's own error line stays empty.
    expect(document.querySelector('.app-sidebar__error')).toBeNull()
    expect(screen.getByRole('dialog')).toBe(dialog)
  })

  it('negative: a refused sidebar rename is announced and the old name stays', async () => {
    overrides.set('PATCH /folders/f-home', () => failure(403, 'Not allowed'))
    const user = userEvent.setup()
    renderAt('/settings')
    await waitFor(() => expect(sidebarTree()).not.toBeNull())
    await user.pointer({ keys: '[MouseRight]', target: within(sidebarTree()!).getByText('Home') })
    await user.click(screen.getByRole('menuitem', { name: 'Rename…' }))
    const input = screen.getByLabelText('Name')
    await user.clear(input)
    await user.type(input, 'Family')
    await user.click(screen.getByRole('button', { name: 'Rename' }))

    const sidebar = screen.getByRole('complementary')
    expect(await within(sidebar).findByRole('alert')).toHaveTextContent('Not allowed')
    expect(within(sidebarTree()!).getByText('Home')).toBeInTheDocument()
  })
})
