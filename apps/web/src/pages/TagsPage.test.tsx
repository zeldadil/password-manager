/** @fileoverview Unit tests for TagsPage (FE-003h).
 *
 * Verifies the tag management UI: create form, tag grid, resource-tag
 * assignment expand/collapse and assign/remove flows.
 *
 * Every test talks to a stateful fake API routed by URL and method (not by
 * call order): a POST/DELETE/PATCH changes what the next GET returns, so a
 * test can tell "the screen re-read the server" from "the screen kept a stale
 * copy" (t_f14e9e6c). The query cache starts empty, as in a real session.
 */

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import './TagsPage'
import { whenQueriesSettled } from '../testQueryWaits'
import { SessionProvider } from '../auth/SessionProvider'
import { routes } from '../routes'
import { FAKE_WRAPPED_FIELDS, withPrelogin } from '../auth/testPmV1'

// pm-v1 login (FE-OPB-1): the login form now runs prelogin → derivation →
// unlock. Derivation is faked here (real crypto: pmV1.test.ts + integration),
// and withPrelogin() answers /auth/prelogin.
vi.mock('@password-manager/crypto/client', async (importOriginal) =>
  (await import('../auth/testPmV1')).mockCryptoClient(await importOriginal<object>()),
)

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  })
}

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

interface FakeTag {
  id: string
  name: string
  color?: string | null
}

interface FakeResource {
  id: string
  name: string
  tagIds: string[]
}

function envelope(action: string, body: unknown): Response {
  return {
    ok: true,
    json: async () => ({
      header: {
        id: 'h1',
        status: 'success',
        servertime: new Date().toISOString(),
        action,
        code: 200,
      },
      body,
    }),
  } as unknown as Response
}

function tagDto(t: FakeTag) {
  return {
    ...t,
    vaultId: 'v1',
    color: t.color ?? null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deleted: false,
  }
}

type FetchStub = ReturnType<typeof vi.fn>

interface ServerOptions {
  /** Answer GET /tags with this instead of the tag list (error/pending cases). */
  tagsResponse?: () => Response
  /** Answer POST /tags with this instead of creating the tag. */
  createResponse?: () => Response
}

/**
 * A stateful fake API. `tags` and `resources` are live: POST/DELETE /tags and
 * PATCH /resources/:id change them, and GETs return their current state.
 * `patches` records every PATCH body in order.
 */
function statefulServer(
  initialTags: FakeTag[],
  initialResources: FakeResource[],
  options: ServerOptions = {},
) {
  const tags = initialTags.map((t) => ({ ...t }))
  const resources = initialResources.map((r) => ({ ...r, tagIds: [...r.tagIds] }))
  const patches: Array<{ id: string; tagIds: string[] }> = []
  const stub = vi.fn((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (url.startsWith('/auth/')) return Promise.resolve(loginOk)

    const tagMatch = /^\/api\/v1\/tags\/([^/?]+)$/.exec(url)
    if (tagMatch && method === 'DELETE') {
      const index = tags.findIndex((t) => t.id === tagMatch[1])
      const [removed] = tags.splice(index, 1)
      for (const r of resources) r.tagIds = r.tagIds.filter((id) => id !== removed.id)
      return Promise.resolve(envelope('DeleteTag', { data: tagDto(removed) }))
    }
    if (url.startsWith('/api/v1/tags') && method === 'POST') {
      if (options.createResponse) return Promise.resolve(options.createResponse())
      const body = JSON.parse(String(init?.body)) as { name: string; color: string | null }
      const created = { id: `t${tags.length + 1}-new`, name: body.name, color: body.color }
      tags.push(created)
      return Promise.resolve(envelope('CreateTag', { data: tagDto(created) }))
    }
    if (url.startsWith('/api/v1/tags')) {
      if (options.tagsResponse) return Promise.resolve(options.tagsResponse())
      return Promise.resolve(
        envelope('ListTags', { data: tags.map(tagDto), pagination: { page: 1, perPage: 20 } }),
      )
    }

    const resourceMatch = /^\/api\/v1\/resources\/([^/?]+)$/.exec(url)
    if (resourceMatch && method === 'PATCH') {
      const body = JSON.parse(String(init?.body)) as { tagIds: string[] }
      const row = resources.find((r) => r.id === resourceMatch[1])!
      row.tagIds = [...body.tagIds]
      patches.push({ id: row.id, tagIds: [...body.tagIds] })
      return Promise.resolve(envelope('PatchResource', { data: { ...row } }))
    }
    if (url.startsWith('/api/v1/resources') && method === 'GET') {
      // Paginated like the real API: limit/offset, per_page default 20, max 100.
      const params = new URL(url, 'http://app.example.test').searchParams
      const page = Math.max(1, Number(params.get('page') ?? '1'))
      const perPage = Math.min(100, Math.max(1, Number(params.get('per_page') ?? '20')))
      return Promise.resolve(
        envelope('ListResources', {
          data: resources
            .slice((page - 1) * perPage, page * perPage)
            .map((r) => ({ ...r, tagIds: [...r.tagIds] })),
          pagination: { page, perPage },
        }),
      )
    }
    return Promise.reject(new Error(`unexpected request ${method} ${url}`))
  })
  return { stub, tags, resources, patches }
}

/** Sign in and land on /vault, as the app does. */
async function signIn(stub: FetchStub) {
  vi.stubGlobal('fetch', withPrelogin(stub))
  const queryClient = makeQueryClient()
  const router = createMemoryRouter(wrapRoutes(routes, queryClient), {
    initialEntries: ['/login'],
  })
  render(<RouterProvider router={router} />)
  const user = userEvent.setup()
  await user.type(screen.getByLabelText('Email'), 'user@example.test')
  await user.type(screen.getByLabelText('Master password'), 'password')
  await user.click(screen.getByRole('button', { name: 'Sign in' }))
  await screen.findByRole('heading', { name: 'Vault', level: 1 })
  return { user, router, queryClient }
}

/** Sign in, then reach /tags by client-side navigation (as the app does). */
async function signInAndNavigate(stub: FetchStub) {
  const { user, router } = await signIn(stub)
  router.navigate('/tags')
  return user
}

/**
 * Sign in, open /tags and wait until every query on screen has settled: tags
 * loaded, and every page of GET /resources read (listAllPages). No polling
 * budget (t_a8ece031): the old 1 s `findByRole('Create tag')` also had to
 * absorb rendering the vault's rows before /tags mounted, which a 120-row
 * fixture on a loaded CI runner did not always fit in.
 */
async function openTagsScreen(stub: FetchStub) {
  const { user, router, queryClient } = await signIn(stub)
  // act() commits the navigation and runs the screen's effects, so its
  // queries have started before we wait for them to settle.
  await act(async () => {
    await router.navigate('/tags')
  })
  // React applies the settled results inside act(), so the DOM is final here.
  await act(() => whenQueriesSettled(queryClient))
  expect(screen.getByRole('heading', { name: 'Create tag' })).toBeTruthy()
  return user
}

describe('TagsPage', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', undefined)
  })

  it('renders the heading and create form', async () => {
    await openTagsScreen(statefulServer([], []).stub)

    expect(screen.getByRole('heading', { name: 'Tags', level: 1 })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Create tag' })).toBeTruthy()
    expect(screen.getByLabelText(/name/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: /create tag/i })).toBeTruthy()
  })

  it('renders the tag list section with count', async () => {
    const server = statefulServer(
      [
        { id: 't1', name: 'Work' },
        { id: 't2', name: 'Personal' },
      ],
      [],
    )
    await openTagsScreen(server.stub)

    expect(await screen.findByText(/tags \(2\)/i)).toBeTruthy()
  })

  it('renders each tag as a card with name and delete button', async () => {
    const server = statefulServer(
      [
        { id: 't1', name: 'Work', color: '#3b82f6' },
        { id: 't2', name: 'Personal', color: '#10b981' },
      ],
      [],
    )
    await openTagsScreen(server.stub)

    // Scoped to the page: the sidebar TagsList lists the same names (t_d52ceca9).
    const page = within(screen.getByRole('main'))
    expect(page.getByText('Work')).toBeTruthy()
    expect(page.getByText('Personal')).toBeTruthy()
    expect(screen.getByRole('button', { name: /delete tag work/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /delete tag personal/i })).toBeTruthy()
  })

  it('creates a tag and clears the form on success', async () => {
    const server = statefulServer([], [])
    const user = await openTagsScreen(server.stub)

    const nameInput = screen.getByLabelText(/name/i) as HTMLInputElement
    await user.type(nameInput, 'NewTag')
    await user.click(screen.getByRole('button', { name: /create tag/i }))

    await waitFor(() => expect(within(screen.getByRole('main')).getByText('NewTag')).toBeTruthy())
    expect(nameInput.value).toBe('')
    expect(server.tags.map((t) => t.name)).toEqual(['NewTag'])
  })

  it('shows a form error when creating with an empty name', async () => {
    const user = await openTagsScreen(statefulServer([], []).stub)

    await user.click(screen.getByRole('button', { name: /create tag/i }))

    expect(await screen.findByText(/tag name is required/i)).toBeTruthy()
    // Field primitive (t_66e49b6d): the error is the name field's description
    // and the field is flagged invalid.
    const nameInput = screen.getByLabelText(/name/i)
    expect(nameInput).toHaveAccessibleDescription('Tag name is required')
    expect(nameInput).toHaveAttribute('aria-invalid', 'true')
  })

  it('shows a form error on API failure', async () => {
    const server = statefulServer([], [], {
      createResponse: () =>
        ({
          ok: false,
          status: 400,
          json: async () => ({ message: 'Name already exists' }),
        }) as unknown as Response,
    })
    const user = await openTagsScreen(server.stub)

    await user.type(screen.getByLabelText(/name/i), 'Work')
    await user.click(screen.getByRole('button', { name: /create tag/i }))

    expect(await screen.findByText(/request failed with status 400/i)).toBeTruthy()
    // The server's message describes the name field; the typed name itself is
    // not flagged invalid, since the server did not say which part failed.
    const nameInput = screen.getByLabelText(/name/i)
    expect(nameInput).toHaveAccessibleDescription(/request failed with status 400/i)
    expect(nameInput).not.toHaveAttribute('aria-invalid')
  })

  it('deletes a tag on confirm', async () => {
    const server = statefulServer([{ id: 't1', name: 'Work' }], [])
    const user = await openTagsScreen(server.stub)

    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await user.click(screen.getByRole('button', { name: /delete tag work/i }))

    await waitFor(() => expect(screen.queryByText('Work')).toBeNull())
    expect(server.stub).toHaveBeenCalledWith(
      expect.stringContaining('/tags/t1'),
      expect.objectContaining({ method: 'DELETE' }),
    )
  })

  it('shows a loading state while tags are fetching', async () => {
    let pendingResolve: () => void = () => {}
    const pending = new Promise<undefined>((resolve) => {
      pendingResolve = () => resolve(undefined)
    })
    const server = statefulServer([], [], {
      tagsResponse: () => ({ ok: true, json: () => pending }) as unknown as Response,
    })
    // The tags query is intentionally pending, so the page shows its loading
    // state instead of the create form.
    await signInAndNavigate(server.stub)

    await screen.findByText('Loading tags…')
    expect(screen.queryByRole('heading', { name: /create tag/i })).toBeNull()

    pendingResolve()
    await pending.catch(() => {})
  })

  it('shows an error state when the tags API fails', async () => {
    const server = statefulServer([], [], {
      tagsResponse: () =>
        ({
          ok: false,
          status: 500,
          json: async () => ({ message: 'Server error' }),
        }) as unknown as Response,
    })
    await signInAndNavigate(server.stub)

    expect(await screen.findByText(/failed to load tags/i)).toBeTruthy()
  })
})

describe('TagsPage — resource tag assignment', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', undefined)
  })

  it('renders resource items with current tags', async () => {
    const server = statefulServer(
      [
        { id: 't1', name: 'Work' },
        { id: 't2', name: 'Personal' },
      ],
      [
        { id: 'r1', name: 'GitHub', tagIds: ['t1'] },
        { id: 'r2', name: 'Internal', tagIds: [] },
      ],
    )
    const user = await openTagsScreen(server.stub)

    expect(await screen.findByText('GitHub')).toBeTruthy()
    expect(screen.getByText('Internal')).toBeTruthy()
    expect(within(screen.getByRole('main')).getByText('Work')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /internal/i }))
    expect(screen.getByText('No tags assigned')).toBeTruthy()
  })

  it('lists resources beyond the first API page (t_fc019d5c)', async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({
      id: `r${i + 1}`,
      name: `Account ${String(i + 1).padStart(3, '0')}`,
      tagIds: [],
    }))
    await openTagsScreen(statefulServer([{ id: 't1', name: 'Work' }], many).stub)

    // Row 120 sits on API page 2 of 100 (page 7 of the API default 20).
    expect(await screen.findByText('Account 120')).toBeTruthy()
    expect(screen.getByText('Account 001')).toBeTruthy()
  })

  it('expands a resource to show tag assignment controls', async () => {
    const server = statefulServer(
      [{ id: 't1', name: 'Work' }],
      [{ id: 'r1', name: 'GitHub', tagIds: [] }],
    )
    const user = await openTagsScreen(server.stub)

    await user.click(await screen.findByRole('button', { name: /github/i }))

    expect(screen.getByLabelText(/add tags by name/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: /assign/i })).toBeTruthy()
  })

  it('assigns tags to a resource by name', async () => {
    const server = statefulServer(
      [
        { id: 't1', name: 'Work' },
        { id: 't2', name: 'Personal' },
      ],
      [{ id: 'r1', name: 'GitHub', tagIds: [] }],
    )
    const user = await openTagsScreen(server.stub)

    await user.click(await screen.findByRole('button', { name: /github/i }))
    await user.type(screen.getByLabelText(/add tags by name/i), 'Work')
    await user.click(screen.getByRole('button', { name: /assign/i }))

    await waitFor(() =>
      expect(server.stub).toHaveBeenCalledWith(
        expect.stringContaining('/resources/r1'),
        expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ tagIds: ['t1'] }) }),
      ),
    )
  })

  it('resolves names case-insensitively across commas and spaces, skipping unknown ones (FE-003j)', async () => {
    const server = statefulServer(
      [
        { id: 't1', name: 'Work' },
        { id: 't2', name: 'Personal' },
      ],
      [{ id: 'r1', name: 'GitHub', tagIds: [] }],
    )
    const user = await openTagsScreen(server.stub)

    await user.click(await screen.findByRole('button', { name: /github/i }))
    await user.type(screen.getByLabelText(/add tags by name/i), ' work,  nosuch ,PERSONAL ')
    await user.click(screen.getByRole('button', { name: /assign/i }))

    await waitFor(() =>
      expect(server.stub).toHaveBeenCalledWith(
        expect.stringContaining('/resources/r1'),
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ tagIds: ['t1', 't2'] }),
        }),
      ),
    )
  })

  it.each([
    ['only unknown names', 'nosuch, other'],
    ['only separators and spaces', ' ,  , '],
  ])('sends nothing when the input holds %s (FE-003j)', async (_label, input) => {
    const server = statefulServer(
      [{ id: 't1', name: 'Work' }],
      [{ id: 'r1', name: 'GitHub', tagIds: [] }],
    )
    const user = await openTagsScreen(server.stub)

    await user.click(await screen.findByRole('button', { name: /github/i }))
    await user.type(screen.getByLabelText(/add tags by name/i), input)
    await user.click(screen.getByRole('button', { name: /assign/i }))
    await new Promise((resolve) => setTimeout(resolve, 50))

    const patches = server.stub.mock.calls.filter(
      ([, init]) => (init as RequestInit | undefined)?.method === 'PATCH',
    )
    expect(patches).toEqual([])
  })

  it('removes a tag from a resource', async () => {
    const server = statefulServer(
      [
        { id: 't1', name: 'Work' },
        { id: 't2', name: 'Personal' },
      ],
      [{ id: 'r1', name: 'GitHub', tagIds: ['t1', 't2'] }],
    )
    const user = await openTagsScreen(server.stub)

    await user.click(await screen.findByRole('button', { name: /github/i }))
    await user.click(screen.getByRole('button', { name: /remove work from github/i }))

    await waitFor(() => expect(server.patches).toEqual([{ id: 'r1', tagIds: ['t2'] }]))
    // …and the screen re-reads the resource: Work is gone, Personal stays.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /remove work from github/i })).toBeNull(),
    )
    expect(screen.getByRole('button', { name: /remove personal from github/i })).toBeTruthy()
  })

  it('clears the assign input after a successful assign', async () => {
    const server = statefulServer(
      [{ id: 't1', name: 'Work' }],
      [{ id: 'r1', name: 'GitHub', tagIds: [] }],
    )
    const user = await openTagsScreen(server.stub)

    await user.click(await screen.findByRole('button', { name: /github/i }))
    const assignInput = screen.getByLabelText(/add tags by name/i) as HTMLInputElement
    await user.type(assignInput, 'Work')
    await user.click(screen.getByRole('button', { name: /assign/i }))

    await waitFor(() => expect(assignInput.value).toBe(''))
  })
})

describe('TagsPage — assignments reflect the server (t_f14e9e6c)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', undefined)
  })

  it('shows an assigned tag without leaving the screen', async () => {
    const server = statefulServer(
      [{ id: 't1', name: 'Work' }],
      [{ id: 'r1', name: 'GitHub', tagIds: [] }],
    )
    const user = await openTagsScreen(server.stub)

    await user.click(await screen.findByRole('button', { name: /github/i }))
    expect(screen.getByText('No tags assigned')).toBeTruthy()
    await user.type(screen.getByLabelText(/add tags by name/i), 'Work')
    await user.click(screen.getByRole('button', { name: 'Assign' }))

    const list = screen.getByRole('list', { name: 'Tags for GitHub' })
    await waitFor(() => expect(list.textContent).toContain('Work'))
    expect(screen.queryByText('No tags assigned')).toBeNull()
  })

  it('adding a tag keeps the tags already on the resource', async () => {
    const server = statefulServer(
      [
        { id: 't1', name: 'Work' },
        { id: 't2', name: 'Personal' },
      ],
      [{ id: 'r1', name: 'GitHub', tagIds: ['t1'] }],
    )
    const user = await openTagsScreen(server.stub)

    await user.click(await screen.findByRole('button', { name: /github/i }))
    await user.type(screen.getByLabelText(/add tags by name/i), 'Personal')
    await user.click(screen.getByRole('button', { name: 'Assign' }))

    await waitFor(() => expect(server.patches).toEqual([{ id: 'r1', tagIds: ['t1', 't2'] }]))
    const list = screen.getByRole('list', { name: 'Tags for GitHub' })
    await waitFor(() => {
      expect(list.textContent).toContain('Work')
      expect(list.textContent).toContain('Personal')
    })
  })

  it('does not send a tag the resource already has twice', async () => {
    const server = statefulServer(
      [
        { id: 't1', name: 'Work' },
        { id: 't2', name: 'Personal' },
      ],
      [{ id: 'r1', name: 'GitHub', tagIds: ['t1'] }],
    )
    const user = await openTagsScreen(server.stub)

    await user.click(await screen.findByRole('button', { name: /github/i }))
    await user.type(screen.getByLabelText(/add tags by name/i), 'work, Personal')
    await user.click(screen.getByRole('button', { name: 'Assign' }))

    await waitFor(() => expect(server.patches).toEqual([{ id: 'r1', tagIds: ['t1', 't2'] }]))
  })
})

/**
 * Wrap a stateful server so every GET /api/v1/resources issued after the
 * first PATCH waits for `release()` (or fails, with `failRefetch`). This opens
 * the window between "PATCH answered" and "fresh resource list landed".
 */
function holdRefetchAfterPatch(
  server: ReturnType<typeof statefulServer>,
  { failRefetch = false }: { failRefetch?: boolean } = {},
) {
  let patched = false
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const stub = vi.fn((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (method === 'PATCH') patched = true
    if (patched && method === 'GET' && url.startsWith('/api/v1/resources')) {
      if (failRefetch) return Promise.reject(new Error('network down'))
      return held.then(() => server.stub(url, init))
    }
    return server.stub(url, init)
  })
  return { stub, release: () => release() }
}

/** Let the first PATCH settle, so a stale-window bug has time to show. */
async function afterFirstPatch(server: ReturnType<typeof statefulServer>) {
  await waitFor(() => expect(server.patches.length).toBe(1))
  await new Promise((resolve) => setTimeout(resolve, 50))
}

describe('TagsPage — no edit acts on a tag list from before the last PATCH (t_f14e9e6c r2)', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', undefined)
  })

  const twoTags = [
    { id: 't1', name: 'Work' },
    { id: 't2', name: 'Personal' },
  ]

  it('a second add while the post-PATCH refetch is in flight keeps the first tag', async () => {
    const server = statefulServer(twoTags, [{ id: 'r1', name: 'GitHub', tagIds: [] }])
    const held = holdRefetchAfterPatch(server)
    const user = await openTagsScreen(held.stub)

    await user.click(await screen.findByRole('button', { name: /github/i }))
    const input = screen.getByLabelText(/add tags by name/i) as HTMLInputElement
    await user.type(input, 'Work')
    await user.click(screen.getByRole('button', { name: 'Assign' }))
    await afterFirstPatch(server)

    // Act inside the window if the screen lets the user; otherwise after it.
    if (!input.disabled) {
      await user.type(input, 'Personal')
      await user.click(screen.getByRole('button', { name: 'Assign' }))
      await waitFor(() => expect(server.patches.length).toBe(2))
    }
    held.release()
    if (server.patches.length === 1) {
      await waitFor(() => expect(input.disabled).toBe(false))
      await user.type(input, 'Personal')
      await user.click(screen.getByRole('button', { name: 'Assign' }))
      await waitFor(() => expect(server.patches.length).toBe(2))
    }

    expect(server.patches[1]).toEqual({ id: 'r1', tagIds: ['t1', 't2'] })
    expect(server.resources[0].tagIds).toEqual(['t1', 't2'])
  })

  it('a remove while the post-PATCH refetch is in flight keeps the just-added tag', async () => {
    const server = statefulServer(twoTags, [{ id: 'r1', name: 'GitHub', tagIds: ['t1'] }])
    const held = holdRefetchAfterPatch(server)
    const user = await openTagsScreen(held.stub)

    await user.click(await screen.findByRole('button', { name: /github/i }))
    await user.type(screen.getByLabelText(/add tags by name/i), 'Personal')
    await user.click(screen.getByRole('button', { name: 'Assign' }))
    await afterFirstPatch(server)

    const removeWork = () =>
      screen.getByRole('button', { name: /remove work from github/i }) as HTMLButtonElement
    if (!removeWork().disabled) {
      await user.click(removeWork())
      await waitFor(() => expect(server.patches.length).toBe(2))
    }
    held.release()
    if (server.patches.length === 1) {
      await waitFor(() => expect(removeWork().disabled).toBe(false))
      await user.click(removeWork())
      await waitFor(() => expect(server.patches.length).toBe(2))
    }

    expect(server.patches[1]).toEqual({ id: 'r1', tagIds: ['t2'] })
    expect(server.resources[0].tagIds).toEqual(['t2'])
  })

  it('keeps assign and remove locked until the refetched list has landed', async () => {
    const server = statefulServer(twoTags, [{ id: 'r1', name: 'GitHub', tagIds: ['t1'] }])
    const held = holdRefetchAfterPatch(server)
    const user = await openTagsScreen(held.stub)

    await user.click(await screen.findByRole('button', { name: /github/i }))
    const input = screen.getByLabelText(/add tags by name/i) as HTMLInputElement
    await user.type(input, 'Personal')
    await user.click(screen.getByRole('button', { name: 'Assign' }))
    await afterFirstPatch(server)

    expect(input.disabled).toBe(true)
    expect(
      (screen.getByRole('button', { name: /remove work from github/i }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)

    held.release()
    await waitFor(() => expect(input.disabled).toBe(false))
    expect(
      (screen.getByRole('button', { name: /remove work from github/i }) as HTMLButtonElement)
        .disabled,
    ).toBe(false)
  })

  it('keeps the assigned tag and the next add correct when the refetch fails', async () => {
    const server = statefulServer(twoTags, [{ id: 'r1', name: 'GitHub', tagIds: [] }])
    const held = holdRefetchAfterPatch(server, { failRefetch: true })
    const user = await openTagsScreen(held.stub)

    await user.click(await screen.findByRole('button', { name: /github/i }))
    const input = screen.getByLabelText(/add tags by name/i) as HTMLInputElement
    await user.type(input, 'Work')
    await user.click(screen.getByRole('button', { name: 'Assign' }))
    await waitFor(() => expect(server.patches.length).toBe(1))

    // The PATCH succeeded, so the screen shows Work even though GET failed…
    const list = screen.getByRole('list', { name: 'Tags for GitHub' })
    await waitFor(() => expect(list.textContent).toContain('Work'))
    // …and the next add is built on it, not on the pre-PATCH list.
    await waitFor(() => expect(input.disabled).toBe(false))
    await user.type(input, 'Personal')
    await user.click(screen.getByRole('button', { name: 'Assign' }))
    await waitFor(() => expect(server.patches.length).toBe(2))
    expect(server.patches[1]).toEqual({ id: 'r1', tagIds: ['t1', 't2'] })
  })

  it('re-reads the server after a PATCH that was committed but answered 500 (t_343ace83)', async () => {
    const server = statefulServer(twoTags, [{ id: 'r1', name: 'GitHub', tagIds: [] }])
    // The server applies the PATCH, then the reply is lost to a 500.
    let failNextPatch = true
    const stub = vi.fn(async (url: string, init?: RequestInit) => {
      const committed = await server.stub(url, init)
      if ((init?.method ?? 'GET') === 'PATCH' && failNextPatch) {
        failNextPatch = false
        return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'boom' } }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        })
      }
      return committed
    })
    const user = await openTagsScreen(stub)

    await user.click(await screen.findByRole('button', { name: /github/i }))
    const input = screen.getByLabelText(/add tags by name/i) as HTMLInputElement
    await user.type(input, 'Work')
    await user.click(screen.getByRole('button', { name: 'Assign' }))
    await waitFor(() => expect(server.patches.length).toBe(1))
    expect(server.resources[0].tagIds).toEqual(['t1'])

    // The reply failed, but the server holds Work: the screen must re-read it…
    const list = screen.getByRole('list', { name: 'Tags for GitHub' })
    await waitFor(() => expect(list.textContent).toContain('Work'))
    // …and build the next add on it, so Work is not silently dropped.
    await waitFor(() => expect(input.disabled).toBe(false))
    await user.type(input, 'Personal')
    await user.click(screen.getByRole('button', { name: 'Assign' }))
    await waitFor(() => expect(server.patches.length).toBe(2))
    expect(server.patches[1]).toEqual({ id: 'r1', tagIds: ['t1', 't2'] })
    expect(server.resources[0].tagIds).toEqual(['t1', 't2'])
  })
})
