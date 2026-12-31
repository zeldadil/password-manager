/** @license
 * Unit tests for VaultPage (FE-003a).
 *
 * Verifies the vault resource list renders the six required columns
 * (Name, Username, URI, Folder, Tags, Actions), loads rows from the API
 * via TanStack Query, and handles loading / error / empty states.
 */

import { act, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { vaultColumns } from './VaultPage'
import { SessionProvider } from '../auth/SessionProvider'
import { routes } from '../routes'
import { FAKE_WRAPPED_FIELDS, withPrelogin } from '../auth/testPmV1'
import { useResourceSaveStore } from '../stores/resourceSaveStore'
import { DEFAULT_GC_TIME_MS, DEFAULT_STALE_TIME_MS } from '../queryClient'

// pm-v1 login (FE-OPB-1): the login form now runs prelogin → derivation →
// unlock. Derivation is faked here (real crypto: pmV1.test.ts + integration),
// and withPrelogin() answers /auth/prelogin so the per-test fetch sequences
// below are unchanged.
vi.mock('@password-manager/crypto/client', async (importOriginal) =>
  (await import('../auth/testPmV1')).mockCryptoClient(await importOriginal<object>()),
)

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
    },
  })
}

/** Wrap every child route element in SessionProvider + QueryClientProvider. */
function wrapRoutes(routeList: RouteObject[], queryClient: QueryClient): RouteObject[] {
  const root = routeList[0]
  return [
    {
      ...root,
      children: root.children?.map((child) => ({
        ...child,
        element: (
          <SessionProvider>
            <QueryClientProvider client={queryClient}>{child.element}</QueryClientProvider>
          </SessionProvider>
        ),
      })) as RouteObject[],
    },
  ] as RouteObject[]
}

type FetchStub = ReturnType<typeof vi.fn>

const loginOk = {
  ok: true,
  json: async () => ({
    accessToken: 'tok',
    refreshToken: 'ref',
    expiresIn: 900,
    tokenType: 'Bearer',
    ...FAKE_WRAPPED_FIELDS,
  }),
} as unknown as Response

/** Render the app (initially at /login) with a global fetch stub wired to
 *  serve the login POST first and then the vault GET.  Returns the stub so
 *  callers can chain additional `.mockResolvedValueOnce` / `.mockRejectedValueOnce`
 *  for refresh / retry flows, plus a `login` helper that types credentials,
 *  submits, and waits for navigation to /vault. */
function renderAppWithLogin(
  stub: FetchStub,
  qc: QueryClient = makeQueryClient(),
): { stub: FetchStub; login: () => Promise<void>; router: ReturnType<typeof createMemoryRouter> } {
  const wrapped = wrapRoutes(routes, qc)
  const router = createMemoryRouter(wrapped, { initialEntries: ['/login'] })
  render(<RouterProvider router={router} />)

  const login = async () => {
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Email'), 'user@example.test')
    await user.type(screen.getByLabelText('Master password'), 'password')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    // Wait for the vault heading — this means LoginPage navigated and called
    // session.login(), so the session is active and VaultPage rendered.
    await screen.findByRole('heading', { name: 'Vault', level: 1 })
    // Give TanStack Query a tick to kick off the vault query after the
    // session flipped to active.
    await Promise.resolve()
  }

  return { stub, login, router }
}

describe('vaultColumns', () => {
  it('returns the six columns the task specifies', () => {
    const cols = vaultColumns()
    expect(cols).toHaveLength(6)
    expect(cols.map((c) => c.key)).toEqual(['name', 'username', 'uri', 'folder', 'tags', 'actions'])
    expect(cols.map((c) => c.label)).toEqual([
      'Name',
      'Username',
      'URI',
      'Folder',
      'Tags',
      'Actions',
    ])
  })
})

/** `rows` is the raw ResourceRow[] — wrapped as the real GET /resources
 *  envelope body shape (ADR-004 list-endpoint: `{ data, pagination }`,
 *  not a bare array). */
function mockResources(rows: unknown): Response {
  return {
    ok: true,
    json: async () => ({
      header: {
        id: 'h1',
        status: 'success',
        servertime: new Date().toISOString(),
        action: 'ListResources',
        code: 200,
      },
      body: { data: rows, pagination: { page: 1, perPage: 20 } },
    }),
  } as unknown as Response
}

function mockError(status = 500): Response {
  return {
    ok: false,
    status,
    json: async () => ({ message: 'boom' }),
  } as unknown as Response
}

/**
 * The shell's sidebar reads GET /folders (t_37fc5ece) and GET /tags
 * (t_d52ceca9) on every screen. The call-order stubs below script VaultPage's
 * own requests only (none of their rows has a folder or a tag, so the vault
 * itself never reads either), so the sidebar's reads are answered here, with
 * an empty list, and never consume one of the scripted replies.
 */
function withShell(stub: FetchStub): FetchStub {
  return vi.fn((input: string, init?: RequestInit) =>
    String(input).startsWith('/api/v1/folders')
      ? Promise.resolve(listBody([], 'ListFolders'))
      : String(input).startsWith('/api/v1/tags')
        ? Promise.resolve(listBody([], 'ListTags'))
        : stub(input, init),
  )
}

/** A list answer, or a failure, or a reply that never comes, or one held until the test resolves it. */
type Lookup = readonly unknown[] | 'error' | 'pending' | Promise<readonly unknown[]>

function listBody(data: readonly unknown[], action: string): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      header: {
        id: 'h1',
        status: 'success',
        servertime: new Date().toISOString(),
        action,
        code: 200,
      },
      body: { data, pagination: { page: 1, perPage: 100 } },
    }),
  } as unknown as Response
}

/**
 * Fetch stub that answers by URL instead of by call order: /auth/* signs in,
 * GET /api/v1/resources returns `resources`, /api/v1/folders and /api/v1/tags
 * return their lists (paginated like the real API: `?page=N&per_page=100`).
 * `folders`/`tags` may also be a function of the requested page.
 */
function routedFetch(opts: {
  /** The rows, or the rows of one API page for a search term ('' = none). */
  resources: readonly unknown[] | ((page: number, search: string) => readonly unknown[])
  folders?: Lookup | ((page: number) => Lookup)
  tags?: Lookup | ((page: number) => Lookup)
}): FetchStub {
  const resourcesAt = (url: string) => {
    const params = new URL(url, 'http://app.example.test').searchParams
    const { resources } = opts
    if (typeof resources !== 'function') return resources
    return resources(Number(params.get('page') ?? '1'), params.get('filter[search]') ?? '')
  }
  const answer = (lookup: Lookup | ((page: number) => Lookup) | undefined, url: string) => {
    const page = Number(new URL(url, 'http://app.example.test').searchParams.get('page') ?? '1')
    const value = typeof lookup === 'function' ? lookup(page) : (lookup ?? [])
    if (value === 'error') return Promise.resolve(mockError())
    if (value === 'pending') return new Promise<Response>(() => {})
    if (value instanceof Promise) return value.then((data) => listBody(data, 'List'))
    return Promise.resolve(listBody(value, 'List'))
  }
  return vi.fn((url: string) => {
    if (url.startsWith('/auth/')) return Promise.resolve(loginOk)
    if (url.startsWith('/api/v1/folders')) return answer(opts.folders, url)
    if (url.startsWith('/api/v1/tags')) return answer(opts.tags, url)
    if (url.startsWith('/api/v1/resources')) return Promise.resolve(mockResources(resourcesAt(url)))
    return Promise.resolve(mockError(404))
  })
}

/** The cell of `row` under the column `label` (cells carry `data-th`). */
function cell(row: HTMLElement, label: string): HTMLElement {
  const td = row.querySelector<HTMLElement>(`td[data-th="${label}"]`)
  if (!td) throw new Error(`no ${label} cell`)
  return td
}

function calledPaths(stub: FetchStub): string[] {
  return stub.mock.calls.map(([url]) => String(url))
}

describe('VaultPage — authenticated', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', undefined)
  })

  it('renders the heading and the six column headers', async () => {
    const stub = vi.fn()
    stub.mockResolvedValueOnce(loginOk)
    stub.mockResolvedValueOnce(
      mockResources([{ id: 'r1', name: 'A', username: '', uri: '', folderId: null, tagIds: [] }]),
    )
    vi.stubGlobal('fetch', withPrelogin(withShell(stub)))

    const { login } = renderAppWithLogin(stub)
    await login()

    const table = await screen.findByRole('table')
    const headers = within(table).getAllByRole('columnheader')
    expect(headers).toHaveLength(6)
    expect(headers.map((h) => h.textContent)).toEqual([
      'Name',
      'Username',
      'URI',
      'Folder',
      'Tags',
      'Actions',
    ])
  })

  it('shows a loading state while the vault query is in flight', async () => {
    let resolvePending: () => void = () => {}
    const pendingJson = new Promise<undefined>((resolve) => {
      resolvePending = () => resolve(undefined)
    })
    const stub = vi.fn()
    stub.mockResolvedValueOnce(loginOk)
    stub.mockResolvedValueOnce({
      ok: true,
      json: () => pendingJson,
    } as unknown as Response)
    vi.stubGlobal('fetch', withPrelogin(withShell(stub)))

    const { login } = renderAppWithLogin(stub)
    await login()

    // Wait specifically for the vault loading text — the route-focus-manager
    // live region also has role="status", so getByRole('status') is ambiguous.
    await screen.findByText('Loading resources…')
    expect(screen.queryByRole('table')).toBeNull()

    resolvePending()
    await pendingJson.catch(() => {})
  })

  it('renders an empty row list when the API returns no resources', async () => {
    const stub = vi.fn()
    stub.mockResolvedValueOnce(loginOk)
    stub.mockResolvedValueOnce(mockResources([]))
    vi.stubGlobal('fetch', withPrelogin(withShell(stub)))

    const { login } = renderAppWithLogin(stub)
    await login()

    expect(await screen.findByText('No resources yet.')).not.toBeNull()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByText(/0 resources/i)).not.toBeNull()
  })

  it('renders a row per resource with the six columns', async () => {
    const stub = routedFetch({
      resources: [
        {
          id: 'res-1',
          name: 'GitHub',
          username: 'adil',
          uri: 'https://github.example.test',
          folderId: null,
          tagIds: ['t-work', 't-prod'],
        },
        {
          id: 'res-2',
          name: 'Internal admin',
          username: '',
          uri: '',
          folderId: 'f-1',
          tagIds: [],
        },
      ],
      folders: [{ id: 'f-1', name: 'Admin', parentId: null }],
      tags: [
        { id: 't-work', name: 'work' },
        { id: 't-prod', name: 'production' },
      ],
    })
    vi.stubGlobal('fetch', withPrelogin(stub))

    const { login } = renderAppWithLogin(stub)
    await login()

    const table = await screen.findByRole('table')
    const rows = within(table).getAllByRole('row')
    expect(rows).toHaveLength(3)

    const dataRows = rows.slice(1)
    expect(dataRows[0]).toHaveTextContent('GitHub')
    expect(dataRows[0]).toHaveTextContent('adil')
    expect(dataRows[0]).toHaveTextContent('https://github.example.test')
    expect(cell(dataRows[0], 'Folder')).toHaveTextContent('—')
    await waitFor(() => expect(cell(dataRows[0], 'Tags')).toHaveTextContent('work'))
    expect(cell(dataRows[0], 'Tags')).toHaveTextContent('production')
    expect(within(dataRows[0]).getByRole('link', { name: 'Open GitHub' })).not.toBeNull()
    expect(within(dataRows[0]).getByRole('link', { name: 'Edit GitHub' })).not.toBeNull()

    expect(dataRows[1]).toHaveTextContent('Internal admin')
    expect(cell(dataRows[1], 'Tags')).toHaveTextContent('—')
    await waitFor(() => expect(cell(dataRows[1], 'Folder')).toHaveTextContent('Admin'))
    expect(within(dataRows[1]).getByRole('link', { name: 'Open Internal admin' })).not.toBeNull()
  })

  it('links each name to /resources/:id and each Edit action to /resources/:id', async () => {
    const stub = vi.fn()
    stub.mockResolvedValueOnce(loginOk)
    stub.mockResolvedValueOnce(
      mockResources([
        {
          id: 'abc-123',
          name: 'MyService',
          username: 'svc',
          uri: '',
          folderId: null,
          tagIds: [],
        },
      ]),
    )
    vi.stubGlobal('fetch', withPrelogin(withShell(stub)))

    const { login } = renderAppWithLogin(stub)
    await login()

    const table = await screen.findByRole('table')
    const nameLink = within(table).getByRole('link', { name: 'Open MyService' })
    expect(nameLink).toHaveAttribute('href', '/resources/abc-123')

    const editLink = within(table).getByRole('link', { name: 'Edit MyService' })
    expect(editLink).toHaveAttribute('href', '/resources/abc-123')
  })

  it('offers a "New resource" link to /resources/new, also when the vault is empty', async () => {
    const stub = vi.fn()
    stub.mockResolvedValueOnce(loginOk)
    stub.mockResolvedValueOnce(mockResources([]))
    vi.stubGlobal('fetch', withPrelogin(withShell(stub)))

    const { login } = renderAppWithLogin(stub)
    await login()

    const link = await screen.findByRole('link', { name: 'New resource' })
    expect(link).toHaveAttribute('href', '/resources/new')
  })

  it('shows a retry affordance on API error', async () => {
    const stub = vi.fn()
    stub.mockResolvedValueOnce(loginOk)
    stub.mockResolvedValueOnce(mockError())
    vi.stubGlobal('fetch', withPrelogin(withShell(stub)))

    const { login } = renderAppWithLogin(stub)
    await login()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Failed to load resources.')

    const retryButton = await screen.findByRole('button', { name: 'Retry' })
    expect(retryButton).not.toBeDisabled()
  })

  it('shows the resource count in the toolbar', async () => {
    const stub = vi.fn()
    stub.mockResolvedValueOnce(loginOk)
    stub.mockResolvedValueOnce(
      mockResources([
        { id: 'r1', name: 'A', username: '', uri: '', folderId: null, tagIds: [] },
        { id: 'r2', name: 'B', username: '', uri: '', folderId: null, tagIds: [] },
        { id: 'r3', name: 'C', username: '', uri: '', folderId: null, tagIds: [] },
      ]),
    )
    vi.stubGlobal('fetch', withPrelogin(withShell(stub)))

    const { login } = renderAppWithLogin(stub)
    await login()

    expect(await screen.findByText('3 resources')).not.toBeNull()
  })

  it('renders a Refresh button that re-triggers the query', async () => {
    const stub = vi.fn()
    stub.mockResolvedValueOnce(loginOk)
    stub.mockResolvedValueOnce(
      mockResources([
        {
          id: 'r1',
          name: 'Old',
          username: '',
          uri: '',
          folderId: null,
          tagIds: [],
        },
      ]),
    )
    stub.mockResolvedValueOnce(
      mockResources([
        {
          id: 'r2',
          name: 'New',
          username: '',
          uri: '',
          folderId: null,
          tagIds: [],
        },
      ]),
    )
    vi.stubGlobal('fetch', withPrelogin(withShell(stub)))

    const { login } = renderAppWithLogin(stub)
    await login()

    const table = await screen.findByRole('table')
    expect(within(table).getByText('Old')).not.toBeNull()
    const refreshButton = await screen.findByRole('button', { name: 'Refresh resource list' })
    await userEvent.click(refreshButton)

    await waitFor(() => expect(within(screen.getByRole('table')).getByText('New')).not.toBeNull())
    expect(stub).toHaveBeenCalledTimes(3)
  })
})

describe('VaultPage — search bar (FE-003c)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', undefined)
  })

  it('renders a labelled search input', async () => {
    const stub = vi.fn()
    stub.mockResolvedValueOnce(loginOk)
    stub.mockResolvedValueOnce(mockResources([]))
    vi.stubGlobal('fetch', withPrelogin(withShell(stub)))

    const { login } = renderAppWithLogin(stub)
    await login()

    const input = await screen.findByLabelText('Search')
    expect(input).toHaveAttribute('type', 'search')
    expect(input).toHaveAttribute('placeholder', 'Search by name, username, or URI')
  })

  it('debounces: does not refetch on every keystroke, only once typing settles', async () => {
    const stub = vi.fn()
    stub.mockResolvedValueOnce(loginOk)
    stub.mockResolvedValueOnce(
      mockResources([
        {
          id: 'r1',
          name: 'GitHub',
          username: '',
          uri: '',
          folderId: null,
          tagIds: [],
        },
      ]),
    )
    stub.mockResolvedValueOnce(mockResources([]))
    vi.stubGlobal('fetch', withPrelogin(withShell(stub)))

    const { login } = renderAppWithLogin(stub)
    await login()
    await screen.findByRole('table')

    const user = userEvent.setup()
    const input = screen.getByLabelText('Search')
    await user.type(input, 'git')

    // Still only the 2 calls from login + initial load — typing itself
    // must not have triggered a request yet.
    expect(stub).toHaveBeenCalledTimes(2)

    await waitFor(() => expect(stub).toHaveBeenCalledTimes(3), { timeout: 1000 })
    const [url] = stub.mock.calls[2] as [string]
    expect(url).toBe(
      `/api/v1/resources?filter[search]=${encodeURIComponent('git')}&page=1&per_page=100`,
    )
  })

  it('shows the matching resources returned by a search', async () => {
    const stub = vi.fn()
    stub.mockResolvedValueOnce(loginOk)
    stub.mockResolvedValueOnce(
      mockResources([
        {
          id: 'r1',
          name: 'GitHub',
          username: '',
          uri: '',
          folderId: null,
          tagIds: [],
        },
        {
          id: 'r2',
          name: 'Bank',
          username: '',
          uri: '',
          folderId: null,
          tagIds: [],
        },
      ]),
    )
    stub.mockResolvedValueOnce(
      mockResources([
        {
          id: 'r1',
          name: 'GitHub',
          username: '',
          uri: '',
          folderId: null,
          tagIds: [],
        },
      ]),
    )
    vi.stubGlobal('fetch', withPrelogin(withShell(stub)))

    const { login } = renderAppWithLogin(stub)
    await login()
    await screen.findByRole('table')

    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Search'), 'git')

    await waitFor(() => {
      const table = screen.getByRole('table')
      expect(within(table).queryByText('Bank')).toBeNull()
      expect(within(table).getByText('GitHub')).not.toBeNull()
    })
  })

  it('shows a Clear button once a search term is entered, which resets the filter', async () => {
    const stub = vi.fn()
    stub.mockResolvedValueOnce(loginOk)
    stub.mockResolvedValueOnce(
      mockResources([
        {
          id: 'r1',
          name: 'GitHub',
          username: '',
          uri: '',
          folderId: null,
          tagIds: [],
        },
      ]),
    )
    stub.mockResolvedValueOnce(mockResources([]))
    stub.mockResolvedValueOnce(
      mockResources([
        {
          id: 'r1',
          name: 'GitHub',
          username: '',
          uri: '',
          folderId: null,
          tagIds: [],
        },
      ]),
    )
    vi.stubGlobal('fetch', withPrelogin(withShell(stub)))

    const { login } = renderAppWithLogin(stub)
    await login()
    await screen.findByRole('table')

    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull()

    const user = userEvent.setup()
    const input = screen.getByLabelText('Search')
    await user.type(input, 'zzz')

    const clearButton = await screen.findByRole('button', { name: 'Clear search' })
    await user.click(clearButton)

    expect(input).toHaveValue('')
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull()
    await waitFor(() =>
      expect(within(screen.getByRole('table')).getByText('GitHub')).not.toBeNull(),
    )
  })

  it('shows a search-specific empty message when no resources match', async () => {
    const stub = vi.fn()
    stub.mockResolvedValueOnce(loginOk)
    stub.mockResolvedValueOnce(
      mockResources([
        {
          id: 'r1',
          name: 'GitHub',
          username: '',
          uri: '',
          folderId: null,
          tagIds: [],
        },
      ]),
    )
    stub.mockResolvedValueOnce(mockResources([]))
    vi.stubGlobal('fetch', withPrelogin(withShell(stub)))

    const { login } = renderAppWithLogin(stub)
    await login()
    await screen.findByRole('table')

    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Search'), 'nomatch')

    expect(await screen.findByText('No resources match “nomatch”.')).not.toBeNull()
    expect(screen.queryByText('No resources yet.')).toBeNull()
  })
})

describe('VaultPage — search term normalisation (FE-003j, t_70373f4b)', () => {
  const ROWS = [
    { id: 'r1', name: 'GitHub', username: '', uri: '', folderId: null, tagIds: [] },
    { id: 'r2', name: 'Bank', username: '', uri: '', folderId: null, tagIds: [] },
  ]

  beforeEach(() => {
    vi.stubGlobal('fetch', undefined)
  })

  function resourceCalls(stub: FetchStub): string[] {
    return calledPaths(stub).filter((p) => p.startsWith('/api/v1/resources'))
  }

  it('a whitespace-only term sends no filter and keeps the full list', async () => {
    const stub = routedFetch({ resources: (_page, search) => (search ? [] : ROWS) })
    vi.stubGlobal('fetch', withPrelogin(stub))
    const { login } = renderAppWithLogin(stub)
    await login()
    await screen.findByRole('table')
    const before = resourceCalls(stub)

    await userEvent.type(screen.getByLabelText('Search'), '   ')
    // Longer than the 300 ms debounce: a filtered query would have been sent by now.
    await act(() => new Promise((resolve) => setTimeout(resolve, 450)))

    expect(resourceCalls(stub)).toEqual(before)
    expect(resourceCalls(stub).some((p) => p.includes('filter[search]'))).toBe(false)
    const table = screen.getByRole('table')
    expect(within(table).getByText('GitHub')).toBeInTheDocument()
    expect(within(table).getByText('Bank')).toBeInTheDocument()
    expect(screen.queryByText(/No resources match/)).toBeNull()
  })

  it('trims the term and encodes query characters, so it stays one search filter', async () => {
    const term = 'a&b=c#d'
    const stub = routedFetch({
      resources: (_page, search) => (search === term ? [ROWS[0]] : search ? [] : ROWS),
    })
    vi.stubGlobal('fetch', withPrelogin(stub))
    const { login } = renderAppWithLogin(stub)
    await login()
    await screen.findByRole('table')

    await userEvent.type(screen.getByLabelText('Search'), `  ${term}  `)

    await waitFor(() =>
      expect(resourceCalls(stub)).toContain(
        '/api/v1/resources?filter[search]=a%26b%3Dc%23d&page=1&per_page=100',
      ),
    )
    // No stray filter / page parameter smuggled in by the term itself.
    for (const path of resourceCalls(stub).filter((p) => p.includes('filter[search]'))) {
      const params = new URL(path, 'http://app.example.test').searchParams
      expect([...params.keys()].sort()).toEqual(['filter[search]', 'page', 'per_page'])
    }
    await waitFor(() => {
      const table = screen.getByRole('table')
      expect(within(table).getByText('GitHub')).toBeInTheDocument()
      expect(within(table).queryByText('Bank')).toBeNull()
    })
  })

  it('a row whose tagIds is null shows no tags and needs no tag lookup', async () => {
    const stub = routedFetch({
      resources: [{ id: 'r1', name: 'Mail', username: '', uri: '', folderId: null, tagIds: null }],
    })
    vi.stubGlobal('fetch', withPrelogin(stub))
    const { login } = renderAppWithLogin(stub)
    await login()

    const table = await screen.findByRole('table')
    const tr = within(table).getByRole('link', { name: 'Open Mail' }).closest('tr') as HTMLElement
    expect(cell(tr, 'Tags')).toHaveTextContent(/^—$/)
    // The sidebar's one /tags read only, no column lookup.
    expect(calledPaths(stub).filter((p) => p.startsWith('/api/v1/tags'))).toHaveLength(1)
  })
})

describe('VaultPage — Folder and Tags columns resolve ids to names (t_af3091c3)', () => {
  // GET /api/v1/resources returns folderId and tagIds only (ADR-004 Resource).
  // The page resolves them against GET /folders and GET /tags.
  beforeEach(() => {
    vi.stubGlobal('fetch', undefined)
    useResourceSaveStore.getState().reset()
  })

  async function rowOf(name: string): Promise<HTMLElement> {
    const table = await screen.findByRole('table')
    const link = within(table).getByRole('link', { name: `Open ${name}` })
    const tr = link.closest('tr')
    if (!tr) throw new Error('no row')
    return tr
  }

  it('shows the folder name and the tag names of each resource', async () => {
    const stub = routedFetch({
      resources: [
        { id: 'r1', name: 'Mail', username: '', uri: '', folderId: 'f-2', tagIds: ['t-b', 't-a'] },
        { id: 'r2', name: 'Bank', username: '', uri: '', folderId: null, tagIds: [] },
      ],
      folders: [
        { id: 'f-1', name: 'Personal', parentId: null },
        { id: 'f-2', name: 'Work', parentId: null },
      ],
      tags: [
        { id: 't-a', name: 'alpha' },
        { id: 't-b', name: 'beta' },
      ],
    })
    vi.stubGlobal('fetch', withPrelogin(stub))
    const { login } = renderAppWithLogin(stub)
    await login()

    const mail = await rowOf('Mail')
    await waitFor(() => expect(cell(mail, 'Folder')).toHaveTextContent(/^Work$/))
    await waitFor(() => {
      const list = within(cell(mail, 'Tags')).getByRole('list', { name: 'Tags for Mail' })
      // The resource's own tag order (tagIds), not the tag list's.
      expect(
        within(list)
          .getAllByRole('listitem')
          .map((li) => li.textContent),
      ).toEqual(['beta', 'alpha'])
    })

    const bank = await rowOf('Bank')
    expect(cell(bank, 'Folder')).toHaveTextContent(/^—$/)
    expect(cell(bank, 'Tags')).toHaveTextContent(/^—$/)
  })

  it('does not request folders or tags for its columns when no resource has any', async () => {
    const stub = routedFetch({
      resources: [{ id: 'r1', name: 'Mail', username: '', uri: '', folderId: null, tagIds: [] }],
    })
    vi.stubGlobal('fetch', withPrelogin(stub))
    const { login } = renderAppWithLogin(stub)
    await login()
    await rowOf('Mail')
    await Promise.resolve()

    const paths = calledPaths(stub)
    // One folder read and one tag read only: the sidebar's (t_37fc5ece,
    // t_d52ceca9), not a column lookup.
    expect(paths.filter((p) => p.startsWith('/api/v1/folders'))).toHaveLength(1)
    expect(paths.filter((p) => p.startsWith('/api/v1/tags'))).toHaveLength(1)
  })

  it('reads every page of folders and tags (beyond the API default page size)', async () => {
    const filler = (prefix: string) =>
      Array.from({ length: 100 }, (_, i) => ({
        id: `${prefix}-${i}`,
        name: `${prefix} ${i}`,
        parentId: null,
      }))
    const stub = routedFetch({
      resources: [
        { id: 'r1', name: 'Mail', username: '', uri: '', folderId: 'f-last', tagIds: ['t-last'] },
      ],
      folders: (page) =>
        page === 1 ? filler('fill-f') : [{ id: 'f-last', name: 'Archive', parentId: null }],
      tags: (page) => (page === 1 ? filler('fill-t') : [{ id: 't-last', name: 'legacy' }]),
    })
    vi.stubGlobal('fetch', withPrelogin(stub))
    const { login } = renderAppWithLogin(stub)
    await login()

    const mail = await rowOf('Mail')
    await waitFor(() => expect(cell(mail, 'Folder')).toHaveTextContent(/^Archive$/))
    await waitFor(() => expect(cell(mail, 'Tags')).toHaveTextContent(/^legacy$/))
    const paths = calledPaths(stub)
    expect(paths).toContain('/api/v1/folders?page=2&per_page=100')
    expect(paths).toContain('/api/v1/tags?page=2&per_page=100')
  })

  it('says the names are loading while the lookups are in flight, never "—"', async () => {
    const stub = routedFetch({
      resources: [
        { id: 'r1', name: 'Mail', username: '', uri: '', folderId: 'f-1', tagIds: ['t-1', 't-2'] },
      ],
      folders: 'pending',
      tags: 'pending',
    })
    vi.stubGlobal('fetch', withPrelogin(stub))
    const { login } = renderAppWithLogin(stub)
    await login()

    const mail = await rowOf('Mail')
    expect(cell(mail, 'Folder')).toHaveTextContent(/^Loading…$/)
    // Two tags, one label: the cell says it once, not once per tag.
    expect(cell(mail, 'Tags')).toHaveTextContent(/^Loading…$/)
    expect(cell(mail, 'Folder').querySelector('.vault-unresolved-cell')).not.toBeNull()
    expect(cell(mail, 'Tags').querySelector('.vault-unresolved-cell')).not.toBeNull()
  })

  it('keeps the list usable and says "Unknown" when the lookups fail, never "—"', async () => {
    const stub = routedFetch({
      resources: [
        {
          id: 'r1',
          name: 'Mail',
          username: 'ann',
          uri: '',
          folderId: 'f-1',
          tagIds: ['t-1', 't-2'],
        },
      ],
      folders: 'error',
      tags: 'error',
    })
    vi.stubGlobal('fetch', withPrelogin(stub))
    const { login } = renderAppWithLogin(stub)
    await login()

    const mail = await rowOf('Mail')
    expect(mail).toHaveTextContent('ann')
    await waitFor(() => expect(cell(mail, 'Folder')).toHaveTextContent(/^Unknown folder$/))
    await waitFor(() =>
      expect(
        within(cell(mail, 'Tags'))
          .getAllByRole('listitem')
          .map((li) => li.textContent),
      ).toEqual(['Unknown tag', 'Unknown tag']),
    )
    // Unresolved names are styled apart (muted, italic) from real names.
    expect(cell(mail, 'Folder').querySelector('.vault-unresolved-cell')).toHaveTextContent(
      'Unknown folder',
    )
    for (const li of within(cell(mail, 'Tags')).getAllByRole('listitem')) {
      expect(li).toHaveClass('vault-tag--unresolved')
    }
    expect(screen.queryByText('Failed to load resources.')).toBeNull()
  })

  it('shows the folder and tags of a pending optimistic edit (FE-003i overlay)', async () => {
    const stub = routedFetch({
      resources: [{ id: 'r1', name: 'Mail', username: '', uri: '', folderId: 'f-1', tagIds: [] }],
      folders: [
        { id: 'f-1', name: 'Personal', parentId: null },
        { id: 'f-2', name: 'Work', parentId: null },
      ],
      tags: [{ id: 't-1', name: 'urgent' }],
    })
    vi.stubGlobal('fetch', withPrelogin(stub))
    const { login } = renderAppWithLogin(stub)
    await login()

    const mail = await rowOf('Mail')
    await waitFor(() => expect(cell(mail, 'Folder')).toHaveTextContent(/^Personal$/))

    act(() => {
      useResourceSaveStore.getState().begin('r1', { folderId: 'f-2', tagIds: ['t-1'] })
    })
    const edited = await rowOf('Mail')
    await waitFor(() => expect(cell(edited, 'Folder')).toHaveTextContent(/^Work$/))
    await waitFor(() => expect(cell(edited, 'Tags')).toHaveTextContent(/^urgent$/))
  })

  /** A query client with the app's own caching defaults (src/queryClient.ts). */
  function appLikeQueryClient(): QueryClient {
    return new QueryClient({
      defaultOptions: {
        queries: {
          staleTime: DEFAULT_STALE_TIME_MS,
          gcTime: DEFAULT_GC_TIME_MS,
          retry: false,
          refetchOnWindowFocus: false,
        },
      },
    })
  }

  function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((r) => {
      resolve = r
    })
    return { promise, resolve }
  }

  it('says "Loading…", not "Unknown", for a new id while a background refetch runs', async () => {
    // State an earlier /vault visit leaves in the cache: the lookups know only
    // the old folder and tag. The resource has since moved into a new folder
    // and got a new tag, so the return visit refetches (staleTime 0) on top of
    // the cached lists — isPending is false, isFetching is true.
    const qc = appLikeQueryClient()
    qc.setQueryData(['vault-lookup', '/folders'], [{ id: 'f-old', name: 'OldFolder' }])
    qc.setQueryData(['vault-lookup', '/tags'], [{ id: 't-old', name: 'old' }])
    const folders = deferred<readonly unknown[]>()
    const tags = deferred<readonly unknown[]>()
    const stub = routedFetch({
      resources: [
        {
          id: 'r1',
          name: 'Mail',
          username: '',
          uri: '',
          folderId: 'f-new',
          tagIds: ['t-old', 't-new'],
        },
      ],
      folders: folders.promise,
      tags: tags.promise,
    })
    vi.stubGlobal('fetch', withPrelogin(stub))
    const { login } = renderAppWithLogin(stub, qc)
    await login()

    const mail = await rowOf('Mail')
    await waitFor(() =>
      expect(calledPaths(stub).some((p) => p.startsWith('/api/v1/folders'))).toBe(true),
    )
    expect(cell(mail, 'Folder')).toHaveTextContent(/^Loading…$/)
    expect(
      within(cell(mail, 'Tags'))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['old', 'Loading…'])
    expect(mail).not.toHaveTextContent('Unknown')

    await act(async () => {
      folders.resolve([
        { id: 'f-old', name: 'OldFolder', parentId: null },
        { id: 'f-new', name: 'NewFolder', parentId: null },
      ])
      tags.resolve([
        { id: 't-old', name: 'old' },
        { id: 't-new', name: 'new' },
      ])
    })
    await waitFor(() => expect(cell(mail, 'Folder')).toHaveTextContent(/^NewFolder$/))
    expect(cell(mail, 'Folder').querySelector('.vault-unresolved-cell')).toBeNull()
    await waitFor(() =>
      expect(
        within(cell(mail, 'Tags'))
          .getAllByRole('listitem')
          .map((li) => li.textContent),
      ).toEqual(['old', 'new']),
    )
    for (const li of within(cell(mail, 'Tags')).getAllByRole('listitem')) {
      expect(li).not.toHaveClass('vault-tag--unresolved')
    }
  })

  it('shows a folder or tag renamed elsewhere on the next visit to /vault', async () => {
    // Nothing invalidates the lookups when /folders or /tags renames an item;
    // the lookups' own staleTime 0 is what re-reads them on the next visit,
    // even within the app's default 30 s freshness window.
    let folderName = 'Personal'
    let tagName = 'urgent'
    const stub = routedFetch({
      resources: [
        { id: 'r1', name: 'Mail', username: '', uri: '', folderId: 'f-1', tagIds: ['t-1'] },
      ],
      folders: () => [{ id: 'f-1', name: folderName, parentId: null }],
      tags: () => [{ id: 't-1', name: tagName }],
    })
    vi.stubGlobal('fetch', withPrelogin(stub))
    const { login, router } = renderAppWithLogin(stub, appLikeQueryClient())
    await login()

    const mail = await rowOf('Mail')
    await waitFor(() => expect(cell(mail, 'Folder')).toHaveTextContent(/^Personal$/))
    await waitFor(() => expect(cell(mail, 'Tags')).toHaveTextContent(/^urgent$/))

    // Renamed on their own screens; leave /vault and come back.
    folderName = 'Home'
    tagName = 'later'
    await act(async () => {
      await router.navigate('/generator')
    })
    await screen.findByRole('heading', { name: 'Generator', level: 1 })
    await act(async () => {
      await router.navigate('/vault')
    })

    const back = await rowOf('Mail')
    await waitFor(() => expect(cell(back, 'Folder')).toHaveTextContent(/^Home$/))
    await waitFor(() => expect(cell(back, 'Tags')).toHaveTextContent(/^later$/))
  })
})
