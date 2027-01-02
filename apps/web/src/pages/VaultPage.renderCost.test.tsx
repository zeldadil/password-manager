/** @fileoverview Vault table render cost (t_87e6d6ca).
 *
 * On a 1 000-resource vault, every keystroke in the search box and every tag
 * click re-rendered all 1 000 rows (t_a1ee8fa8 profile: ~40 ms per keystroke,
 * ~200 ms between a tag click and its request). These tests pin which state
 * changes may render a row, and which must not.
 *
 * Row renders are counted through `monogram()`: the row calls it once per
 * render, for its own name, and nothing else on the page does. The test
 * renders the real route table (RequireAuth → shell → VaultPage) against a
 * fake API whose answers the test can hold back. All data is synthetic.
 */

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRoutes } from '../routes'
import { authenticatedTestSession } from '../auth/testSession'
import { createQueryClient } from '../queryClient'
import { useResourceSaveStore } from '../stores/resourceSaveStore'
import { monogram } from './vaultMonogram'
import { vaultColumns } from './vaultColumns'

vi.mock('./vaultMonogram', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./vaultMonogram')>()
  return { monogram: vi.fn(actual.monogram) }
})
vi.mock('./vaultColumns', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./vaultColumns')>()
  return { vaultColumns: vi.fn(actual.vaultColumns) }
})

const rowRenders = vi.mocked(monogram)
/** The table calls `vaultColumns()` once per render (its header), and nothing else does. */
const tableRenders = vi.mocked(vaultColumns)

/**
 * Fibers under the vault `<tbody>` that rendered in a commit, whatever the
 * cause: a parent render, a state change, or a context the component reads
 * (a router `<Link>` re-renders on every URL change, even under a memoized
 * row). Read through the hook React offers to DevTools, installed before
 * react-dom loads: a fiber rendered when its props or hook state object
 * changed since the previous commit.
 */
const commits = vi.hoisted(() => {
  type Fiber = {
    type: unknown
    child: Fiber | null
    sibling: Fiber | null
    alternate: Fiber | null
    memoizedProps: unknown
    memoizedState: unknown
  }
  const seen = new WeakMap<Fiber, { props: unknown; state: unknown }>()
  const state = { bodyRenders: 0 }
  const visit = (fiber: Fiber | null, inBody: boolean) => {
    for (let f = fiber; f !== null; f = f.sibling) {
      const body = inBody || f.type === 'tbody'
      if (inBody) {
        const last = seen.get(f) ?? (f.alternate ? seen.get(f.alternate) : undefined)
        if (last && (last.props !== f.memoizedProps || last.state !== f.memoizedState)) {
          state.bodyRenders += 1
        }
        const now = { props: f.memoizedProps, state: f.memoizedState }
        seen.set(f, now)
        if (f.alternate) seen.set(f.alternate, now)
      }
      visit(f.child, body)
    }
  }
  ;(globalThis as Record<string, unknown>).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onCommitFiberRoot: (_id: number, root: { current: Fiber }) => visit(root.current, false),
    onCommitFiberUnmount: () => {},
    onPostCommitFiberRoot: () => {},
    checkDCE: () => {},
  }
  return state
})

const TAG_A = '11111111-1111-4111-8111-111111111111'
const TAG_B = '22222222-2222-4222-8222-222222222222'
const FOLDER = '33333333-3333-4333-8333-333333333333'

interface FakeResource {
  id: string
  name: string
  folderId: string | null
  tagIds: string[]
}

const ROWS = 30
let resources: FakeResource[]
/** When set, GET /resources with this `filter[search]` / `filter[tag]` waits for release(). */
let holdFilter: string | null
let held: Array<() => void> = []
/** When set, GET on this lookup list waits for releaseLookup() (the sidebar reads it too). */
let holdLookup: '/tags' | '/folders' | null = null
let heldLookup: Array<() => void> = []
const release = () => held.splice(0).forEach((resolve) => resolve())
const releaseLookup = () => heldLookup.splice(0).forEach((resolve) => resolve())

function envelope(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      header: { id: 'h', status: 'success', servertime: '', action: 'X', code: 200 },
      body,
    }),
  } as unknown as Response
}

const meta = {
  vaultId: 'vault-1',
  color: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
  deleted: false,
}

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input)
  const method = init?.method ?? 'GET'
  const parsed = new URL(url, 'http://app.example.test')
  const path = parsed.pathname.replace(/^\/api\/v1/, '')
  const page = Number(parsed.searchParams.get('page') ?? '1')
  // A fresh copy of every object on each answer, as a real response would be.
  const list = (data: unknown[]) =>
    envelope({ data: page === 1 ? JSON.parse(JSON.stringify(data)) : [], pagination: { page } })

  if (method === 'GET' && path === '/resources') {
    const search = parsed.searchParams.get('filter[search]')
    const tag = parsed.searchParams.get('filter[tag]')
    // '' = the unfiltered list.
    const filter = search ?? tag ?? ''
    if (filter === holdFilter) {
      await new Promise<void>((resolve) => held.push(resolve))
    }
    return list(
      resources
        .filter((r) => search === null || r.name.toLowerCase().includes(search.toLowerCase()))
        .filter((r) => tag === null || r.tagIds.includes(tag))
        .map((r) => ({ ...r, username: `${r.id}@example.test`, uri: null })),
    )
  }
  if (method === 'GET' && path === holdLookup) {
    await new Promise<void>((resolve) => heldLookup.push(resolve))
  }
  if (method === 'GET' && path === '/tags') {
    return list([
      { id: TAG_A, name: 'Alpha', ...meta },
      { id: TAG_B, name: 'Beta', ...meta },
    ])
  }
  if (method === 'GET' && path === '/folders') {
    return list([{ id: FOLDER, name: 'Work', parentId: null, ...meta }])
  }
  throw new Error(`unrouted ${method} ${url}`)
}

function renderVault(path = '/vault') {
  const router = createMemoryRouter(buildRoutes({ initialSession: authenticatedTestSession() }), {
    initialEntries: [path],
  })
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { router }
}

const countText = () => document.querySelector('.vault-count')?.textContent ?? ''

/** The full list is shown, with every folder and tag name resolved. */
async function waitForFullList() {
  await waitFor(() => expect(countText()).toBe(`${ROWS} resources`))
  await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument())
  await waitFor(() => expect(screen.getAllByText('Work').length).toBeGreaterThan(0))
}

/** Names of the rows rendered since the last reset. */
const renderedNames = () => rowRenders.mock.calls.map(([name]) => name)

/** Counts `<tr>` nodes removed from a `<tbody>` one at a time, from now on. */
function trackRowRemovals(): () => number {
  let count = 0
  const original = Node.prototype.removeChild
  vi.spyOn(Node.prototype, 'removeChild').mockImplementation(function <T extends Node>(
    this: Node,
    child: T,
  ): T {
    if (this.nodeName === 'TBODY' && child.nodeName === 'TR') count += 1
    return original.call(this, child) as T
  })
  return () => count
}

beforeEach(() => {
  resources = Array.from({ length: ROWS }, (_, i) => ({
    id: `r${String(i).padStart(2, '0')}`,
    name: `Entry ${String(i).padStart(2, '0')}`,
    folderId: i % 3 === 0 ? FOLDER : null,
    tagIds: i % 5 === 0 ? [TAG_A] : i % 7 === 0 ? [TAG_B] : [],
  }))
  holdFilter = null
  held = []
  holdLookup = null
  heldLookup = []
  rowRenders.mockClear()
  useResourceSaveStore.getState().reset()
  vi.stubGlobal('fetch', vi.fn(fakeFetch))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('VaultPage render cost (t_87e6d6ca)', () => {
  it('counts one render per row on the first load (the probe works)', async () => {
    renderVault()
    await waitForFullList()
    const names = new Set(renderedNames())
    expect(names.size).toBe(ROWS)
    expect(tableRenders).toHaveBeenCalled()
  })

  it('does not render the table itself on a keystroke', async () => {
    const user = userEvent.setup()
    renderVault()
    await waitForFullList()
    holdFilter = 'entry 1'
    tableRenders.mockClear()

    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'entry 1')
    expect(tableRenders, 'table renders caused by the keystrokes').not.toHaveBeenCalled()
    await waitFor(() => expect(countText()).toBe('Searching…'))
    await act(async () => release())
    await waitFor(() => expect(countText()).toBe('10 resources matching “entry 1”'))
    // Not blind: the new result set does render the table.
    expect(tableRenders).toHaveBeenCalled()
  })

  it('renders no row while typing in the search box, nor while the search is in flight', async () => {
    const user = userEvent.setup()
    renderVault()
    await waitForFullList()
    holdFilter = 'entry 1'
    rowRenders.mockClear()
    commits.bodyRenders = 0

    const box = screen.getByRole('searchbox', { name: 'Search' })
    await user.type(box, 'entry 1')
    expect(box).toHaveValue('entry 1')
    expect(renderedNames(), 'rows rendered by the keystrokes').toEqual([])

    // The debounce fires: the request is held, the count says so.
    await waitFor(() => expect(countText()).toBe('Searching…'))
    expect(renderedNames(), 'rows rendered while the search is in flight').toEqual([])
    expect(commits.bodyRenders, 'components rendered in the table body').toBe(0)

    await act(async () => release())
    await waitFor(() => expect(countText()).toBe('10 resources matching “entry 1”'))
    expect(screen.getAllByRole('link', { name: /^Open / })).toHaveLength(10)
  })

  it('swaps the whole table body for a new result set instead of removing rows one by one', async () => {
    const user = userEvent.setup()
    renderVault()
    await waitForFullList()
    const fullBody = document.querySelector('tbody')
    const removals = trackRowRemovals()

    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'entry 1')
    await waitFor(() => expect(countText()).toBe('10 resources matching “entry 1”'))
    expect(document.querySelector('tbody')).not.toBe(fullBody)
    expect(removals(), 'rows removed one by one from the table body').toBe(0)

    // Same on the way back to the full list, and for a tag filter.
    const searchBody = document.querySelector('tbody')
    await user.click(screen.getByRole('button', { name: 'Clear search' }))
    await waitFor(() => expect(countText()).toBe(`${ROWS} resources`))
    expect(document.querySelector('tbody')).not.toBe(searchBody)
    const sidebar = screen.getByRole('complementary', { name: 'Vault navigation' })
    const tagList = within(sidebar).getByRole('list', { name: 'Filter by tag' })
    await user.click(within(tagList).getByRole('button', { name: 'Alpha' }))
    await waitFor(() => expect(countText()).toBe('6 resources tagged “Alpha”'))
    expect(removals(), 'rows removed one by one from the table body').toBe(0)
  })

  it('renders no row between a tag click and its answer', async () => {
    const user = userEvent.setup()
    renderVault()
    await waitForFullList()
    holdFilter = TAG_A
    rowRenders.mockClear()
    commits.bodyRenders = 0

    const sidebar = screen.getByRole('complementary', { name: 'Vault navigation' })
    const tagList = within(sidebar).getByRole('list', { name: 'Filter by tag' })
    await user.click(within(tagList).getByRole('button', { name: 'Alpha' }))
    await waitFor(() => expect(countText()).toBe('Searching…'))
    expect(renderedNames(), 'rows rendered before the tagged rows arrive').toEqual([])
    // Nothing inside the rows re-renders on the URL change either (no
    // component reading the router location, such as a <Link>, per row).
    expect(commits.bodyRenders, 'components rendered in the table body').toBe(0)

    await act(async () => release())
    await waitFor(() => expect(countText()).toBe('6 resources tagged “Alpha”'))
  })

  it('re-renders no row when a refresh brings back the same rows', async () => {
    const user = userEvent.setup()
    renderVault()
    await waitForFullList()
    rowRenders.mockClear()
    holdFilter = ''

    await user.click(screen.getByRole('button', { name: 'Refresh resource list' }))
    await waitFor(() => expect(countText()).toBe('Searching…'))
    expect(renderedNames(), 'rows rendered while the refresh is in flight').toEqual([])
    await act(async () => release())
    await waitFor(() => expect(countText()).toBe(`${ROWS} resources`))
    expect(renderedNames()).toEqual([])
  })

  it('re-renders only the row whose data changed on a refresh', async () => {
    const user = userEvent.setup()
    renderVault()
    await waitForFullList()
    rowRenders.mockClear()

    resources[4] = { ...resources[4], name: 'Renamed entry' }
    const body = document.querySelector('tbody')
    commits.bodyRenders = 0
    await user.click(screen.getByRole('button', { name: 'Refresh resource list' }))
    await screen.findByRole('link', { name: 'Open Renamed entry' })
    expect(renderedNames()).toEqual(['Renamed entry'])
    // The body counter sees renders (it is not blind): the renamed row's.
    expect(commits.bodyRenders).toBeGreaterThan(0)
    // A refresh of the same list keeps the table body: rows are updated in place.
    expect(document.querySelector('tbody')).toBe(body)
  })

  it('re-renders only the edited row when an optimistic edit starts and settles', async () => {
    renderVault()
    await waitForFullList()
    rowRenders.mockClear()

    let saveId = 0
    act(() => {
      saveId = useResourceSaveStore.getState().begin('r02', { name: 'Edited entry' })
    })
    expect(screen.getByRole('link', { name: 'Open Edited entry' })).toBeInTheDocument()
    expect(renderedNames()).toEqual(['Edited entry'])
    const rowOf = (name: string) => screen.getByRole('link', { name: `Open ${name}` }).closest('tr')
    expect(rowOf('Edited entry')).toHaveAttribute('aria-busy', 'true')

    rowRenders.mockClear()
    act(() => useResourceSaveStore.getState().settle('r02', saveId))
    expect(screen.getByRole('link', { name: 'Open Entry 02' })).toBeInTheDocument()
    expect(renderedNames()).toEqual(['Entry 02'])
    expect(rowOf('Entry 02')).not.toHaveAttribute('aria-busy')
  })

  /** Texts of one column's cells, row order. */
  const column = (th: 'Folder' | 'Tags') =>
    Array.from(document.querySelectorAll(`td[data-th="${th}"]`)).map((td) => td.textContent ?? '')

  it.each([
    {
      lookup: '/tags' as const,
      other: 'Folder' as const,
      otherName: 'Work',
      rows: 'tagged',
      has: (r: FakeResource) => r.tagIds.length > 0,
    },
    {
      lookup: '/folders' as const,
      other: 'Tags' as const,
      otherName: 'Alpha',
      rows: 'foldered',
      has: (r: FakeResource) => r.folderId !== null,
    },
  ])('re-renders only the $rows rows when the $lookup names arrive', async (c) => {
    holdLookup = c.lookup
    renderVault()
    await waitFor(() => expect(countText()).toBe(`${ROWS} resources`))
    await waitFor(() => expect(heldLookup.length).toBeGreaterThan(0))
    // The other lookup first, so only the held one is left to change.
    await waitFor(() => expect(column(c.other)).toContain(c.otherName))
    expect(screen.getAllByText('Loading…').length).toBeGreaterThan(0)
    rowRenders.mockClear()

    await act(async () => releaseLookup())
    await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument())
    const expected = resources.filter(c.has).map((r) => r.name)
    expect(expected.length).toBeGreaterThan(0)
    expect(expected.length).toBeLessThan(ROWS)
    expect(new Set(renderedNames())).toEqual(new Set(expected))
  })
})

describe('VaultPage row links (plain anchors, t_87e6d6ca)', () => {
  const link = (name: string) => screen.getByRole('link', { name })

  it('points each row link at its resource page', async () => {
    renderVault()
    await waitForFullList()
    expect(link('Open Entry 03')).toHaveAttribute('href', '/resources/r03')
    expect(link('Edit Entry 03')).toHaveAttribute('href', '/resources/r03')
  })

  it('navigates in the app on a plain click and on Enter', async () => {
    const user = userEvent.setup()
    const { router } = renderVault()
    await waitForFullList()

    await user.click(link('Open Entry 03'))
    expect(router.state.location.pathname).toBe('/resources/r03')

    await act(() => router.navigate('/vault'))
    await waitForFullList()
    link('Edit Entry 07').focus()
    await user.keyboard('{Enter}')
    expect(router.state.location.pathname).toBe('/resources/r07')
  })

  it.each([
    ['Ctrl', { ctrlKey: true }],
    ['Meta', { metaKey: true }],
    ['Shift', { shiftKey: true }],
    ['Alt', { altKey: true }],
    ['middle button', { button: 1 }],
  ])('leaves a %s click to the browser (new tab / window)', async (_label, init) => {
    const { router } = renderVault()
    await waitForFullList()
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init })
    act(() => {
      link('Open Entry 03').dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(false)
    expect(router.state.location.pathname).toBe('/vault')
  })

  it('handles a plain click itself (no full page load)', async () => {
    const { router } = renderVault()
    await waitForFullList()
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    act(() => {
      link('Edit Entry 05').dispatchEvent(event)
    })
    expect(event.defaultPrevented).toBe(true)
    await waitFor(() => expect(router.state.location.pathname).toBe('/resources/r05'))
  })
})
