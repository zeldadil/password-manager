/** @license
 * The vault list reads every API page — t_fc019d5c.
 *
 * GET /api/v1/resources is paginated (default per_page=20, capped at 100) and
 * its body carries no total. The list used to read page 1 only: a vault of 100
 * resources showed 20 rows and "20 resources", with nothing saying the other
 * 80 existed. These tests serve the rows page by page, like the real API
 * (`name ASC, id ASC`, limit/offset), for the unfiltered list and a search.
 *
 * Real route table (RequireAuth, AppShell, VaultPage) and QueryClient; only
 * the HTTP layer is a stub. AR-4: synthetic data only.
 */

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildRoutes } from '../routes'
import { authenticatedTestSession } from '../auth/testSession'

interface Row {
  id: string
  name: string
  username: string | null
  uri: string | null
  folderId: string | null
  tagIds: string[]
}

/** `count` synthetic rows named `<prefix> 001`…, already in API order. */
function rows(count: number, prefix: string): Row[] {
  return Array.from({ length: count }, (_, i) => {
    const n = String(i + 1).padStart(4, '0')
    return {
      id: `${prefix}-${n}`,
      name: `${prefix} ${n}`,
      username: null,
      uri: `https://${prefix}-${n}.example.test`,
      folderId: null,
      tagIds: [],
    }
  })
}

function envelope(data: readonly unknown[], page: number, perPage: number): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      header: { id: 'h', status: 'success', servertime: '', action: 'List', code: 200 },
      body: { data, pagination: { page, perPage } },
    }),
  } as unknown as Response
}

/**
 * A paginating server over `all` (unfiltered) or the rows whose name contains
 * the search term — limit/offset with the API's own defaults (20, max 100).
 */
function paginatingServer(all: readonly Row[]) {
  const paths: string[] = []
  const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    paths.push(url)
    const parsed = new URL(url, 'http://app.example.test')
    if (!parsed.pathname.startsWith('/api/v1/resources')) return envelope([], 1, 100)
    const page = Math.max(1, Number(parsed.searchParams.get('page') ?? '1'))
    const perPage = Math.min(100, Math.max(1, Number(parsed.searchParams.get('per_page') ?? '20')))
    const term = (parsed.searchParams.get('filter[search]') ?? '').toLowerCase()
    const matching = term ? all.filter((r) => r.name.toLowerCase().includes(term)) : all
    return envelope(matching.slice((page - 1) * perPage, page * perPage), page, perPage)
  })
  return { fetchStub, paths }
}

function renderVault() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  })
  const router = createMemoryRouter(buildRoutes({ initialSession: authenticatedTestSession() }), {
    initialEntries: ['/vault'],
  })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

function bodyRows(): HTMLElement[] {
  const table = screen.getByRole('table')
  return within(table).getAllByRole('row').slice(1) // minus the header row
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('VaultPage lists every API page (t_fc019d5c)', () => {
  it('lists all 100 resources of a 100-resource vault, and the counter reads "100 resources"', async () => {
    const server = paginatingServer(rows(100, 'acct'))
    vi.stubGlobal('fetch', server.fetchStub)
    renderVault()

    expect(await screen.findByText('100 resources')).toBeInTheDocument()
    expect(bodyRows()).toHaveLength(100)
    expect(screen.getByRole('link', { name: 'Open acct 0100' })).toBeInTheDocument()
    expect(screen.queryByText(/More may exist/)).toBeNull()
  })

  it('lists a vault larger than one API page in full (250 rows over 3 pages)', async () => {
    const server = paginatingServer(rows(250, 'acct'))
    vi.stubGlobal('fetch', server.fetchStub)
    renderVault()

    expect(await screen.findByText('250 resources')).toBeInTheDocument()
    expect(bodyRows()).toHaveLength(250)
    const listPaths = server.paths.filter((p) => p.startsWith('/api/v1/resources'))
    expect(listPaths).toEqual([
      '/api/v1/resources?page=1&per_page=100',
      '/api/v1/resources?page=2&per_page=100',
      '/api/v1/resources?page=3&per_page=100',
    ])
  })

  it('does not truncate a search whose matches span more than one API page', async () => {
    const server = paginatingServer([...rows(130, 'mail'), ...rows(40, 'bank')])
    vi.stubGlobal('fetch', server.fetchStub)
    renderVault()
    expect(await screen.findByText('170 resources')).toBeInTheDocument()

    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Search'), 'mail')

    expect(await screen.findByText('130 resources matching “mail”')).toBeInTheDocument()
    expect(bodyRows()).toHaveLength(130)
    expect(server.paths).toContain('/api/v1/resources?filter[search]=mail&page=2&per_page=100')
  })

  it('says so explicitly when it stops at its page cap with more rows possibly left', async () => {
    // A server that still has rows after 50 full pages (5000 resources + 1).
    const server = paginatingServer(rows(5001, 'acct'))
    vi.stubGlobal('fetch', server.fetchStub)
    renderVault()

    const notice = await screen.findByText(/More may exist/, undefined, { timeout: 10_000 })
    expect(notice).toHaveAttribute('role', 'status')
    expect(notice).toHaveTextContent(
      'Showing the first 5000 resources. More may exist: use the search to narrow the list.',
    )
    expect(screen.getByText('5000+ resources')).toBeInTheDocument()
    await waitFor(() => expect(bodyRows()).toHaveLength(5000))
  }, 30_000)
})
