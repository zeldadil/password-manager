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

import { getConfig, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildRoutes } from '../routes'
import { authenticatedTestSession } from '../auth/testSession'
import { whenQuerySettled } from '../testQueryWaits'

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

function renderVault(): QueryClient {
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
  return queryClient
}

/**
 * Waits until the vault list query for `search` ('' = unfiltered) has read
 * every page and React has rendered the result (t_1f3c6a62). Driven by query
 * cache events, with no polling budget: the `findBy*` this replaces (1 s, or
 * 10 s for the 5000-row case) also had to absorb rendering hundreds or
 * thousands of rows, which a loaded runner did not always fit in.
 *
 * It runs in RTL's asyncWrapper, the wrapper `findBy*`/`waitFor` use, not in
 * act(): a search query only exists once the 300 ms debounce timer has fired
 * and React has re-rendered with the new term, and inside an act() scope React
 * holds that render until the scope ends, so the wait would never see the
 * query. Ordering once it has settled: notifyManager hands the result to
 * useQuery (a useSyncExternalStore update, rendered synchronously) before our
 * resolve runs; probed in all four tests, the DOM already showed the final
 * counter when the wait resolved. asyncWrapper then also drains a macrotask.
 */
async function listSettled(queryClient: QueryClient, search = ''): Promise<void> {
  await getConfig().asyncWrapper(() => whenQuerySettled(queryClient, ['resources', search]))
}

function bodyRows(): HTMLElement[] {
  const table = screen.getByRole('table')
  // `hidden: true` skips Testing Library's per-element visibility check (a
  // getComputedStyle walk up the tree for every candidate), which alone took
  // 2.3 s of the 2.8 s needed to count 5000 rows on an idle host (t_1f3c6a62).
  // These tests are about which rows are listed, not about CSS visibility,
  // and nothing on this screen hides a table row.
  return within(table).getAllByRole('row', { hidden: true }).slice(1) // minus the header row
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('VaultPage lists every API page (t_fc019d5c)', () => {
  it('lists all 100 resources of a 100-resource vault, and the counter reads "100 resources"', async () => {
    const server = paginatingServer(rows(100, 'acct'))
    vi.stubGlobal('fetch', server.fetchStub)
    await listSettled(renderVault())

    expect(screen.getByText('100 resources')).toBeInTheDocument()
    expect(bodyRows()).toHaveLength(100)
    expect(screen.getByRole('link', { name: 'Open acct 0100' })).toBeInTheDocument()
    expect(screen.queryByText(/More may exist/)).toBeNull()
  })

  it('lists a vault larger than one API page in full (250 rows over 3 pages)', async () => {
    const server = paginatingServer(rows(250, 'acct'))
    vi.stubGlobal('fetch', server.fetchStub)
    await listSettled(renderVault())

    expect(screen.getByText('250 resources')).toBeInTheDocument()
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
    const queryClient = renderVault()
    await listSettled(queryClient)
    expect(screen.getByText('170 resources')).toBeInTheDocument()

    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Search'), 'mail')

    await listSettled(queryClient, 'mail')
    expect(screen.getByText('130 resources matching “mail”')).toBeInTheDocument()
    expect(bodyRows()).toHaveLength(130)
    expect(server.paths).toContain('/api/v1/resources?filter[search]=mail&page=2&per_page=100')
  })

  // Own timeout, from measurements (t_1f3c6a62): React renders 5000 rows here
  // (about 3.5 s on an idle host; its 50 page reads take ~15 ms) and Testing
  // Library then reads that DOM (~2.4 s), so the test takes ~6.5 s idle. That
  // work is what the test asserts and it scales with the host's load: with
  // 6 busy loops on 4 cores (load ~12), 30 runs of this file gave a median of
  // 14.5 s, 28.6 s at most among passing runs, and two runs of 34.4 s and
  // 52.5 s that the old 30 s limit failed. 90 s leaves ~1.7× that worst case.
  it('says so explicitly when it stops at its page cap with more rows possibly left', async () => {
    // A server that still has rows after 50 full pages (5000 resources + 1).
    const server = paginatingServer(rows(5001, 'acct'))
    vi.stubGlobal('fetch', server.fetchStub)
    await listSettled(renderVault())

    const notice = screen.getByText(/More may exist/)
    expect(notice).toHaveAttribute('role', 'status')
    expect(notice).toHaveTextContent(
      'Showing the first 5000 resources. More may exist: use the search to narrow the list.',
    )
    expect(screen.getByText('5000+ resources')).toBeInTheDocument()
    expect(bodyRows()).toHaveLength(5000)
  }, 90_000)
})
