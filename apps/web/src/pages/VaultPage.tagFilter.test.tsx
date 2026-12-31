/** @fileoverview Filter the vault by tag — sidebar TagsList + VaultPage (t_d52ceca9).
 *
 * Every test renders the real route table (RequireAuth → shell → page) against
 * a fake API that applies `filter[search]` and `filter[tag]` the way the real
 * one does (t_6c134a63: ANDed; a substring match on the name is enough here),
 * so a test can tell "the filter was sent and applied" from "the rows were
 * hidden client-side". Tag ids are canonical UUID v4, the only form the API
 * accepts for `filter[tag]`. All data is synthetic.
 */

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRoutes } from '../routes'
import { authenticatedTestSession } from '../auth/testSession'
import { createQueryClient } from '../queryClient'
import { parseTagFilter, resourceListPath, vaultTagFilterPath } from '../hooks/useTags'

const WORK = '11111111-1111-4111-8111-111111111111'
const HOME = '22222222-2222-4222-8222-222222222222'
const EMPTY = '33333333-3333-4333-8333-333333333333'

interface FakeTag {
  id: string
  name: string
}
interface FakeResource {
  id: string
  name: string
  tagIds: string[]
}

let tags: FakeTag[]
let resources: FakeResource[]
/** Every request, as `METHOD url` (query string kept). */
let requests: string[]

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

function tagDto(t: FakeTag) {
  return {
    ...t,
    vaultId: 'vault-1',
    color: null,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    deleted: false,
  }
}

function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input)
  const method = init?.method ?? 'GET'
  requests.push(`${method} ${url}`)
  const parsed = new URL(url, 'http://app.example.test')
  const path = parsed.pathname.replace(/^\/api\/v1/, '')
  const page = Number(parsed.searchParams.get('page') ?? '1')
  const list = (data: unknown[]) =>
    Promise.resolve(envelope({ data: page === 1 ? data : [], pagination: { page } }))

  if (method === 'GET' && path === '/resources') {
    const search = (parsed.searchParams.get('filter[search]') ?? '').toLowerCase()
    const tag = parsed.searchParams.get('filter[tag]')
    return list(
      resources
        .filter((r) => r.name.toLowerCase().includes(search))
        .filter((r) => tag === null || r.tagIds.includes(tag))
        .map((r) => ({ ...r, username: null, uri: null, folderId: null })),
    )
  }
  if (method === 'GET' && path === '/tags') return list(tags.map(tagDto))
  if (method === 'POST' && path === '/tags') {
    const { name } = JSON.parse(String(init?.body)) as { name: string }
    const created = { id: EMPTY, name }
    tags = [...tags, created]
    return Promise.resolve(envelope(tagDto(created), 201))
  }
  if (method === 'GET' && path === '/folders') return list([])
  return Promise.reject(new Error(`unrouted ${method} ${url}`))
}

function renderAt(path: string) {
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

/** A tag button of the sidebar TagsList. */
function sidebarTag(name: string) {
  const sidebar = screen.getByRole('complementary', { name: 'Vault navigation' })
  return within(within(sidebar).getByRole('list', { name: 'Filter by tag' })).getByRole('button', {
    name,
  })
}

async function findSidebarTag(name: string) {
  await waitFor(() => expect(sidebarTag(name)).toBeInTheDocument())
  return sidebarTag(name)
}

/** The names in the vault table, in order. */
function vaultNames(): string[] {
  return screen.queryAllByRole('link', { name: /^Open / }).map((a) => a.textContent ?? '')
}

function resourceRequests(): string[] {
  return requests.filter((r) => r.startsWith('GET /api/v1/resources'))
}

beforeEach(() => {
  tags = [
    { id: WORK, name: 'Work' },
    { id: HOME, name: 'Home' },
  ]
  resources = [
    { id: 'r1', name: 'Mail work', tagIds: [WORK] },
    { id: 'r2', name: 'Bank', tagIds: [WORK, HOME] },
    { id: 'r3', name: 'Mail home', tagIds: [HOME] },
    { id: 'r4', name: 'Notes', tagIds: [] },
  ]
  requests = []
  vi.stubGlobal('fetch', vi.fn(fakeFetch))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('tag filter helpers', () => {
  it('accepts a canonical UUID v4 tag id only', () => {
    expect(parseTagFilter(WORK)).toBe(WORK)
    // Negative controls: anything the API would refuse with a 400 is ignored.
    expect(parseTagFilter(null)).toBeNull()
    expect(parseTagFilter('')).toBeNull()
    expect(parseTagFilter('t1')).toBeNull()
    expect(parseTagFilter('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')).not.toBeNull()
    expect(parseTagFilter('AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA')).toBeNull() // not lowercase
    expect(parseTagFilter('11111111-1111-1111-8111-111111111111')).toBeNull() // not v4
    expect(parseTagFilter(`${WORK}&filter[search]=x`)).toBeNull()
  })

  it('builds the list path with each filter only when it is set', () => {
    expect(resourceListPath('', null)).toBe('/resources')
    expect(resourceListPath('a b', null)).toBe('/resources?filter[search]=a%20b')
    expect(resourceListPath('', WORK)).toBe(`/resources?filter[tag]=${WORK}`)
    expect(resourceListPath('mail', WORK)).toBe(
      `/resources?filter[search]=mail&filter[tag]=${WORK}`,
    )
  })

  it('links a tag to the filtered vault, and no tag to the plain vault', () => {
    expect(vaultTagFilterPath(WORK)).toBe(`/vault?tag=${WORK}`)
    expect(vaultTagFilterPath(null)).toBe('/vault')
  })

  it('encodes a search term so it can neither add nor override a filter (FE-003j)', () => {
    // A term carrying query syntax stays one filter[search] value.
    const path = resourceListPath(`x&filter[tag]=${WORK}#frag+%`, null)
    expect(path).toBe(`/resources?filter[search]=x%26filter%5Btag%5D%3D${WORK}%23frag%2B%25`)
    const params = new URL(path, 'http://app.example.test').searchParams
    expect([...params.keys()]).toEqual(['filter[search]'])
    expect(params.get('filter[search]')).toBe(`x&filter[tag]=${WORK}#frag+%`)
    // With a real tag filter, the term still cannot replace it.
    const both = new URL(resourceListPath(`&filter[tag]=${HOME}`, WORK), 'http://app.example.test')
      .searchParams
    expect(both.getAll('filter[tag]')).toEqual([WORK])
  })

  it('ignores a ?tag= value with surrounding spaces or a trailing slash (FE-003j)', () => {
    expect(parseTagFilter(undefined)).toBeNull()
    expect(parseTagFilter(` ${WORK}`)).toBeNull()
    expect(parseTagFilter(`${WORK} `)).toBeNull()
    expect(parseTagFilter(`${WORK}/`)).toBeNull()
  })
})

describe('sidebar TagsList', () => {
  it('lists the tags from GET /tags, none active on the unfiltered vault', async () => {
    renderAt('/vault')
    expect(await findSidebarTag('Work')).toHaveAttribute('aria-pressed', 'false')
    expect(sidebarTag('Home')).toHaveAttribute('aria-pressed', 'false')
    expect(requests).toContain('GET /api/v1/tags?page=1&per_page=100')
  })

  it('shows a tag created on the Tags screen without a reload', async () => {
    const user = userEvent.setup()
    renderAt('/tags')
    await findSidebarTag('Work')
    await user.type(screen.getByLabelText(/^Name/), 'Archive')
    await user.click(screen.getByRole('button', { name: 'Create tag' }))
    expect(await findSidebarTag('Archive')).toBeInTheDocument()
  })
})

describe('VaultPage — filter by tag', () => {
  it('a click on a sidebar tag sends filter[tag] and shows only the tagged resources', async () => {
    const user = userEvent.setup()
    const { router } = renderAt('/vault')
    await waitFor(() => expect(vaultNames()).toHaveLength(4))
    expect(screen.queryByRole('group', { name: 'Active tag filter' })).toBeNull()

    await user.click(await findSidebarTag('Work'))

    await waitFor(() => expect(vaultNames()).toEqual(['Mail work', 'Bank']))
    // Negative control: the untagged and the other tag's resources are gone.
    expect(vaultNames()).not.toContain('Mail home')
    expect(vaultNames()).not.toContain('Notes')
    expect(router.state.location.pathname).toBe('/vault')
    expect(router.state.location.search).toBe(`?tag=${WORK}`)
    expect(resourceRequests()).toContain(
      `GET /api/v1/resources?filter[tag]=${WORK}&page=1&per_page=100`,
    )
    const chip = screen.getByRole('group', { name: 'Active tag filter' })
    expect(chip).toHaveTextContent('Tag: Work')
    expect(sidebarTag('Work')).toHaveAttribute('aria-pressed', 'true')
    expect(sidebarTag('Home')).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByText(/^2 resources tagged “Work”$/)).toBeInTheDocument()
  })

  it('combines with the search: both filters are sent and the search term is kept', async () => {
    const user = userEvent.setup()
    renderAt('/vault')
    await waitFor(() => expect(vaultNames()).toHaveLength(4))

    await user.type(screen.getByLabelText('Search'), 'mail')
    await waitFor(() => expect(vaultNames()).toEqual(['Mail work', 'Mail home']))

    await user.click(await findSidebarTag('Work'))

    await waitFor(() => expect(vaultNames()).toEqual(['Mail work']))
    expect(resourceRequests()).toContain(
      `GET /api/v1/resources?filter[search]=mail&filter[tag]=${WORK}&page=1&per_page=100`,
    )
    expect(screen.getByLabelText('Search')).toHaveValue('mail')
    expect(screen.getByText(/^1 resource tagged “Work” matching “mail”$/)).toBeInTheDocument()

    // Switching tags keeps the search too.
    await user.click(sidebarTag('Home'))
    await waitFor(() => expect(vaultNames()).toEqual(['Mail home']))
    expect(screen.getByLabelText('Search')).toHaveValue('mail')
  })

  it('"Clear tag filter" drops the filter, keeps the search and moves focus to the search box', async () => {
    const user = userEvent.setup()
    const { router } = renderAt(`/vault?tag=${WORK}`)
    await waitFor(() => expect(vaultNames()).toEqual(['Mail work', 'Bank']))
    await user.type(screen.getByLabelText('Search'), 'mail')
    await waitFor(() => expect(vaultNames()).toEqual(['Mail work']))

    await user.click(screen.getByRole('button', { name: 'Clear tag filter' }))

    await waitFor(() => expect(vaultNames()).toEqual(['Mail work', 'Mail home']))
    expect(router.state.location.search).toBe('')
    expect(screen.queryByRole('group', { name: 'Active tag filter' })).toBeNull()
    expect(sidebarTag('Work')).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByLabelText('Search')).toHaveValue('mail')
    expect(screen.getByLabelText('Search')).toHaveFocus()
    expect(resourceRequests().at(-1)).toBe(
      'GET /api/v1/resources?filter[search]=mail&page=1&per_page=100',
    )
  })

  it('a second click on the active sidebar tag clears the filter', async () => {
    const user = userEvent.setup()
    const { router } = renderAt(`/vault?tag=${HOME}`)
    await waitFor(() => expect(vaultNames()).toEqual(['Bank', 'Mail home']))
    expect(await findSidebarTag('Home')).toHaveAttribute('aria-pressed', 'true')

    await user.click(sidebarTag('Home'))

    await waitFor(() => expect(vaultNames()).toHaveLength(4))
    expect(router.state.location.search).toBe('')
    expect(sidebarTag('Home')).toHaveAttribute('aria-pressed', 'false')
  })

  it('a tag clicked on another screen opens the vault filtered by it', async () => {
    const user = userEvent.setup()
    const { router } = renderAt('/tags')
    // The highlight belongs to the vault: no tag is active on /tags.
    expect(await findSidebarTag('Home')).toHaveAttribute('aria-pressed', 'false')

    await user.click(sidebarTag('Home'))

    expect(await screen.findByRole('heading', { level: 1, name: 'Vault' })).toBeInTheDocument()
    expect(router.state.location.search).toBe(`?tag=${HOME}`)
    await waitFor(() => expect(vaultNames()).toEqual(['Bank', 'Mail home']))
  })

  it('says so when no resource carries the tag', async () => {
    tags = [...tags, { id: EMPTY, name: 'Empty' }]
    renderAt(`/vault?tag=${EMPTY}`)
    expect(await screen.findByText('No resources tagged “Empty”.')).toBeInTheDocument()
  })

  it('ignores a ?tag= value that is not a tag id (no filter sent, no chip)', async () => {
    renderAt('/vault?tag=not-a-tag-id')
    await waitFor(() => expect(vaultNames()).toHaveLength(4))
    expect(resourceRequests().every((r) => !r.includes('filter[tag]'))).toBe(true)
    expect(screen.queryByRole('group', { name: 'Active tag filter' })).toBeNull()
  })

  it('names an unknown tag id instead of showing a blank filter', async () => {
    // A tag deleted since the link was made: the API answers an empty list.
    const gone = '44444444-4444-4444-8444-444444444444'
    renderAt(`/vault?tag=${gone}`)
    const chip = await screen.findByRole('group', { name: 'Active tag filter' })
    await waitFor(() => expect(chip).toHaveTextContent('Tag: Unknown tag'))
    expect(await screen.findByText('No resources tagged “Unknown tag”.')).toBeInTheDocument()
    // Still clearable.
    await act(async () => {
      await userEvent.setup().click(screen.getByRole('button', { name: 'Clear tag filter' }))
    })
    await waitFor(() => expect(vaultNames()).toHaveLength(4))
  })
})
