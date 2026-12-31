/** @license
 * Unit tests for ResourceForm (FE-003e, t_59303b60) — REAL crypto.
 *
 * The form encrypts with the shipped `encryptResourceSecret` (ADR-010) under a
 * freshly generated, non-extractable AES-256-GCM key with the vault-key usages;
 * the tests open every POST/PATCH body with the shipped `decryptResourceSecret`.
 * Only the HTTP layer is a stub (routed by method + path).
 *
 * Covers the acceptance criterion "Name (required), username, URI, description,
 * folder select, tag multi-select, resource type select", the generator
 * integration (`onFill(password)` fills the password field), create with a
 * client id (incl. the 409 /id recovery flow asked by qa), edit (metadata-only
 * PATCH without secret fields; password change re-encrypted), and the security
 * gate: the password stays in component state, never in Web Storage, the query
 * cache, the URL, or a request body in clear, and it is dropped on lock.
 *
 * AR-4: synthetic data only (example.test hosts, short generated literals).
 */

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, Outlet, RouterProvider, useLocation } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { decryptResourceSecret, encryptResourceSecret } from '@password-manager/crypto/client'
import { SessionProvider, useSession } from '../auth/SessionProvider'
import { authenticatedTestSession } from '../auth/testSession'
import { formatViolations, runAxe } from '../a11y/axe'
import ResourceForm, { FORM_MESSAGES } from './ResourceForm'

const RESOURCE_ID = '0b6c3f9e-2d41-4c8a-9f1e-7a5b3c2d1e0f'
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const NEW_PW = 'Synth-pw-4k9q'
const OLD_PW = 'old-pw-7z'

let vaultKey: CryptoKey

beforeAll(async () => {
  vaultKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
})

const FOLDERS = [
  { id: 'f-work', name: 'Work', parentId: null },
  { id: 'f-infra', name: 'Infra', parentId: 'f-work' },
  { id: 'f-home', name: 'Home', parentId: null },
]
const TAGS = [
  { id: 't-prod', name: 'prod', color: null },
  { id: 't-2fa', name: '2fa', color: null },
  { id: 't-old', name: 'legacy', color: null },
]

// ── HTTP stub ────────────────────────────────────────────────────────────────

type Handler = (body: unknown) => Response | Promise<Response>
interface Recorded {
  method: string
  path: string
  body: unknown
}

let routes: Map<string, Handler[]>
let recorded: Recorded[]

function ok(body: unknown, status = 200): Response {
  return {
    ok: true,
    status,
    json: async () => ({
      header: { id: 'h', status: 'success', servertime: '', action: 'X', code: status },
      body,
    }),
  } as unknown as Response
}

function fail(status: number, field = ''): Response {
  return {
    ok: false,
    status,
    json: async () => ({
      header: {
        id: 'h',
        status: 'error',
        servertime: '',
        action: 'X',
        code: status,
        message: 'rule',
      },
      body: { errors: [{ code: 'E', field, message: 'rule' }] },
    }),
  } as unknown as Response
}

/** Queue one response for `METHOD /path` (path without the /api/v1 prefix and query). */
function on(method: string, path: string, handler: Handler) {
  const key = `${method} ${path}`
  routes.set(key, [...(routes.get(key) ?? []), handler])
}

function fetchImpl(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input)
  const method = init?.method ?? 'GET'
  const path = url.replace(/^\/api\/v1/, '').replace(/\?.*$/, '')
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
  recorded.push({ method, path, body })
  const queue = routes.get(`${method} ${path}`)
  const handler = queue && queue.length > 1 ? queue.shift() : queue?.[0]
  if (!handler) return Promise.reject(new Error(`unrouted ${method} ${path}`))
  return Promise.resolve(handler(body))
}

function writes(): Recorded[] {
  return recorded.filter((r) => r.method === 'POST' || r.method === 'PATCH')
}

function serveLists() {
  on('GET', '/folders', () => ok({ data: FOLDERS, pagination: { page: 1, perPage: 100 } }))
  on('GET', '/tags', () => ok({ data: TAGS, pagination: { page: 1, perPage: 100 } }))
}

async function storedDto(
  overrides: Record<string, unknown> = {},
  payload?: Record<string, unknown>,
) {
  const blob = await encryptResourceSecret(vaultKey, RESOURCE_ID, {
    v: 1,
    password: OLD_PW,
    ...payload,
  })
  return {
    id: RESOURCE_ID,
    vaultId: 'vault-1',
    ownerId: 'user-1',
    name: 'GitHub',
    username: 'octo-user',
    uri: 'https://git.example.test/login',
    description: 'Work account',
    type: 'password-and-description',
    secretCiphertext: blob.ciphertext,
    secretIv: blob.iv,
    secretTag: blob.tag,
    metadataEncrypted: false,
    folderId: 'f-infra',
    tagIds: ['t-prod', 't-2fa'],
    permissionIds: [],
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-20T15:30:00.000Z',
    deleted: false,
    ...overrides,
  }
}

// ── Harness ─────────────────────────────────────────────────────────────────

function LockButton() {
  const { clear } = useSession()
  return (
    <button type="button" onClick={clear}>
      test-lock
    </button>
  )
}

function Where() {
  const location = useLocation()
  const notice = (location.state as { notice?: string } | null)?.notice
  return (
    <p data-testid="where">
      {location.pathname}
      {notice ? ` | ${notice}` : ''}
    </p>
  )
}

interface RenderOptions {
  resourceId?: string
  withKey?: boolean
}

function renderForm({ resourceId, withKey = true }: RenderOptions = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  })
  const session = { ...authenticatedTestSession(), vaultKey: withKey ? vaultKey : null }
  const start = resourceId === undefined ? '/resources/new' : `/resources/${resourceId}`
  const page = (
    <main>
      <h1>{resourceId === undefined ? 'New resource' : 'Edit resource'}</h1>
      <LockButton />
      <ResourceForm resourceId={resourceId} />
    </main>
  )
  const router = createMemoryRouter(
    [
      {
        element: (
          <SessionProvider initialSession={session}>
            <QueryClientProvider client={queryClient}>
              {/* In a landmark, so axe's `region` rule grades only the form. */}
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
          { path: '/unlock', element: <p>unlock page</p> },
          { path: '/login', element: <p>login page</p> },
        ],
      },
    ],
    { initialEntries: [start] },
  )
  render(<RouterProvider router={router} />)
  return { queryClient, router }
}

beforeEach(() => {
  routes = new Map()
  recorded = []
  vi.stubGlobal('fetch', vi.fn(fetchImpl))
  localStorage.clear()
  sessionStorage.clear()
  document.title = 'Resource form test'
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function fillRequired(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText(/^Name/), 'Mail')
}

/** Create mode: the name and the (required) password. */
async function fillCreate(user: ReturnType<typeof userEvent.setup>) {
  await fillRequired(user)
  await user.type(screen.getByLabelText(/^Password/), NEW_PW)
}

function body(r: Recorded): Record<string, unknown> {
  return r.body as Record<string, unknown>
}

function blobOf(b: Record<string, unknown>) {
  return {
    ciphertext: String(b.secretCiphertext),
    iv: String(b.secretIv),
    tag: String(b.secretTag),
  }
}

// ── Fields (AC) ─────────────────────────────────────────────────────────────

describe('ResourceForm — fields (AC)', () => {
  it('shows name (required), username, URI, description, folder, tags, type and password', async () => {
    serveLists()
    renderForm()

    const name = screen.getByLabelText(/^Name/)
    expect(name).toBeRequired()
    expect(screen.getByLabelText('Username')).toBeInTheDocument()
    expect(screen.getByLabelText('URI')).toBeInTheDocument()
    expect(screen.getByLabelText('Description').tagName).toBe('TEXTAREA')
    expect(screen.getByLabelText(/^Password/)).toHaveAttribute('type', 'password')

    const type = screen.getByLabelText('Resource type') as HTMLSelectElement
    expect(Array.from(type.options).map((o) => o.textContent)).toEqual([
      'Username, password, URI',
      'Password and description',
    ])

    const folder = screen.getByLabelText('Folder') as HTMLSelectElement
    await waitFor(() => expect(folder.options.length).toBe(4))
    // Tree paths, sorted, so nested folders are unambiguous.
    expect(Array.from(folder.options).map((o) => o.textContent)).toEqual([
      'No folder',
      'Home',
      'Work',
      'Work / Infra',
    ])

    const tags = screen.getByRole('group', { name: 'Tags' })
    const boxes = await within(tags).findAllByRole('checkbox')
    expect(
      boxes.map((b) => b.getAttribute('aria-label') ?? b.closest('label')?.textContent),
    ).toEqual(['2fa', 'legacy', 'prod'])
  })

  it('asks for /folders and /tags with the maximum page size', async () => {
    serveLists()
    renderForm()
    await screen.findByRole('checkbox', { name: 'prod' })
    const urls = vi.mocked(fetch).mock.calls.map((c) => String(c[0]))
    expect(urls).toContain('/api/v1/folders?page=1&per_page=100')
    expect(urls).toContain('/api/v1/tags?page=1&per_page=100')
  })

  it('says so when there are no tags yet', async () => {
    on('GET', '/folders', () => ok({ data: [], pagination: { page: 1, perPage: 100 } }))
    on('GET', '/tags', () => ok({ data: [], pagination: { page: 1, perPage: 100 } }))
    renderForm()
    expect(await screen.findByText(FORM_MESSAGES.noTags)).toBeInTheDocument()
  })

  it('shows a retryable error when the folders cannot be loaded', async () => {
    on('GET', '/folders', () => fail(500))
    on('GET', '/folders', () => ok({ data: FOLDERS, pagination: { page: 1, perPage: 100 } }))
    on('GET', '/tags', () => ok({ data: TAGS, pagination: { page: 1, perPage: 100 } }))
    const user = userEvent.setup()
    renderForm()
    expect(await screen.findByText(FORM_MESSAGES.foldersFailed)).toBeInTheDocument()
    // Field primitive (t_66e49b6d): the failure describes the folder select.
    expect(screen.getByLabelText('Folder')).toHaveAccessibleDescription(FORM_MESSAGES.foldersFailed)
    await user.click(screen.getByRole('button', { name: 'Retry loading folders' }))
    await waitFor(() =>
      expect((screen.getByLabelText('Folder') as HTMLSelectElement).options.length).toBe(4),
    )
    expect(screen.getByLabelText('Folder')).not.toHaveAttribute('aria-describedby')
  })

  it('requires a name: an empty or blank name is refused before any request', async () => {
    serveLists()
    const user = userEvent.setup()
    renderForm()
    await user.type(screen.getByLabelText(/^Name/), '   ')
    await user.click(screen.getByRole('button', { name: 'Create resource' }))

    const name = screen.getByLabelText(/^Name/)
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(name).toHaveAccessibleDescription(FORM_MESSAGES.nameRequired)
    expect(name).toHaveFocus()
    expect(writes()).toEqual([])
  })

  it('keeps the name error while only spaces are typed, and clears it on the first real character (FE-003j)', async () => {
    serveLists()
    const user = userEvent.setup()
    renderForm()
    await user.click(screen.getByRole('button', { name: 'Create resource' }))
    const name = screen.getByLabelText(/^Name/)
    expect(name).toHaveAttribute('aria-invalid', 'true')

    await user.type(name, '  ')
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(name).toHaveAccessibleDescription(FORM_MESSAGES.nameRequired)

    await user.type(name, 'G')
    expect(name).not.toHaveAttribute('aria-invalid')
    expect(screen.queryByText(FORM_MESSAGES.nameRequired)).toBeNull()
    expect(writes()).toEqual([])
  })

  // Architect decision on t_59303b60 (2026-12-30): password required and
  // non-empty on create; qa probe (attachment 338) kept as a regression test.
  it('requires a password on create: an empty password is refused before any request, on the field', async () => {
    serveLists()
    on('POST', '/resources', (b) => ok({ ...(b as object) }, 201))
    const user = userEvent.setup()
    renderForm()
    const pw = screen.getByLabelText(/^Password/)
    expect(pw).toBeRequired()
    await fillRequired(user)
    await user.click(screen.getByRole('button', { name: 'Create resource' }))
    await new Promise((r) => setTimeout(r, 100))

    expect(writes()).toEqual([])
    expect(pw).toHaveAttribute('aria-invalid', 'true')
    expect(pw).toHaveAccessibleDescription(FORM_MESSAGES.passwordRequired)
    expect(pw).toHaveFocus()
    expect(screen.getByLabelText(/^Name/)).not.toHaveAttribute('aria-invalid')
    expect(screen.getByTestId('where')).toHaveTextContent('/resources/new')
  })

  it('flags both fields when name and password are empty, focusing the name', async () => {
    serveLists()
    const user = userEvent.setup()
    renderForm()
    await user.click(screen.getByRole('button', { name: 'Create resource' }))
    const name = screen.getByLabelText(/^Name/)
    expect(name).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText(/^Password/)).toHaveAttribute('aria-invalid', 'true')
    expect(name).toHaveFocus()
    expect(writes()).toEqual([])
  })

  it('clears the password error once a password is typed, then creates', async () => {
    serveLists()
    on('POST', '/resources', (b) => ok({ ...(b as object) }, 201))
    const user = userEvent.setup()
    renderForm()
    await fillRequired(user)
    await user.click(screen.getByRole('button', { name: 'Create resource' }))
    const pw = screen.getByLabelText(/^Password/)
    expect(pw).toHaveAttribute('aria-invalid', 'true')
    await user.type(pw, NEW_PW)
    expect(pw).not.toHaveAttribute('aria-invalid')
    expect(screen.queryByText(FORM_MESSAGES.passwordRequired)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Create resource' }))
    await waitFor(() => expect(writes()).toHaveLength(1))
  })

  it('clears the password error when the generator fills the field', async () => {
    serveLists()
    const user = userEvent.setup()
    renderForm()
    await fillRequired(user)
    await user.click(screen.getByRole('button', { name: 'Create resource' }))
    const pw = screen.getByLabelText(/^Password/)
    expect(pw).toHaveAttribute('aria-invalid', 'true')
    await user.click(screen.getByRole('button', { name: 'Generate password' }))
    await user.click(screen.getByRole('button', { name: 'Fill form' }))
    expect(pw).not.toHaveAttribute('aria-invalid')
  })

  it('does not trim the password: a spaces-only password is accepted and encrypted as typed', async () => {
    serveLists()
    on('POST', '/resources', (b) => ok({ ...(b as object) }, 201))
    const user = userEvent.setup()
    renderForm()
    await fillRequired(user)
    await user.type(screen.getByLabelText(/^Password/), '   ')
    await user.click(screen.getByRole('button', { name: 'Create resource' }))
    await waitFor(() => expect(writes()).toHaveLength(1))
    const sent = body(writes()[0])
    expect(await decryptResourceSecret(vaultKey, String(sent.id), blobOf(sent))).toEqual({
      v: 1,
      password: '   ',
    })
  })

  it('shows and hides the password on request', async () => {
    serveLists()
    const user = userEvent.setup()
    renderForm()
    const pw = screen.getByLabelText(/^Password/)
    await user.click(screen.getByRole('button', { name: 'Show password' }))
    expect(pw).toHaveAttribute('type', 'text')
    await user.click(screen.getByRole('button', { name: 'Hide password' }))
    expect(pw).toHaveAttribute('type', 'password')
  })
})

// ── Generator ───────────────────────────────────────────────────────────────

describe('ResourceForm — generator (FE-003f onFill)', () => {
  it('"Fill form" in the generator fills the password field, which is then encrypted', async () => {
    serveLists()
    on('POST', '/resources', (b) => ok({ ...(b as object) }, 201))
    const user = userEvent.setup()
    renderForm()

    const toggle = screen.getByRole('button', { name: 'Generate password' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const generated = (screen.getByLabelText('Generated password') as HTMLInputElement).value
    expect(generated.length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: 'Fill form' }))
    const pw = screen.getByLabelText(/^Password/) as HTMLInputElement
    expect(pw.value).toBe(generated)
    expect(pw).toHaveFocus()
    // The panel closes once it has filled the field.
    expect(screen.queryByLabelText('Generated password')).toBeNull()

    await fillRequired(user)
    await user.click(screen.getByRole('button', { name: 'Create resource' }))
    await waitFor(() => expect(writes()).toHaveLength(1))
    const sent = body(writes()[0])
    expect(await decryptResourceSecret(vaultKey, String(sent.id), blobOf(sent))).toEqual({
      v: 1,
      password: generated,
    })
  })
})

// ── Create ──────────────────────────────────────────────────────────────────

describe('ResourceForm — create', () => {
  it('POSTs every field with a client UUID v4 and the password encrypted under it, then goes to /vault', async () => {
    serveLists()
    on('POST', '/resources', (b) => ok({ ...(b as object) }, 201))
    const user = userEvent.setup()
    const { queryClient } = renderForm()

    await user.type(screen.getByLabelText(/^Name/), '  Mail  ')
    await user.type(screen.getByLabelText('Username'), 'mail-user')
    await user.type(screen.getByLabelText('URI'), 'https://mail.example.test')
    await user.type(screen.getByLabelText('Description'), 'Personal inbox')
    await user.selectOptions(screen.getByLabelText('Resource type'), 'password-and-description')
    await screen.findByRole('option', { name: 'Work / Infra' })
    await user.selectOptions(screen.getByLabelText('Folder'), 'f-infra')
    await user.click(screen.getByRole('checkbox', { name: 'prod' }))
    await user.click(screen.getByRole('checkbox', { name: '2fa' }))
    await user.type(screen.getByLabelText(/^Password/), NEW_PW)
    await user.click(screen.getByRole('button', { name: 'Create resource' }))

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/vault'))
    expect(writes()).toHaveLength(1)
    const post = writes()[0]
    expect(post.path).toBe('/resources')
    const sent = body(post)
    expect(sent.id).toMatch(UUID_V4)
    expect(sent).toMatchObject({
      name: 'Mail',
      username: 'mail-user',
      uri: 'https://mail.example.test',
      description: 'Personal inbox',
      type: 'password-and-description',
      folderId: 'f-infra',
    })
    expect([...(sent.tagIds as string[])].sort()).toEqual(['t-2fa', 't-prod'])
    expect(JSON.stringify(sent)).not.toContain(NEW_PW)
    expect(await decryptResourceSecret(vaultKey, String(sent.id), blobOf(sent))).toEqual({
      v: 1,
      password: NEW_PW,
    })
    // The password never reached Web Storage or the query cache.
    expect(JSON.stringify({ ...localStorage })).not.toContain(NEW_PW)
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(NEW_PW)
    const cached = queryClient
      .getQueryCache()
      .getAll()
      .map((q) => q.state.data)
    expect(JSON.stringify(cached)).not.toContain(NEW_PW)
  })

  it('sends empty optional fields as null and no folder as null', async () => {
    serveLists()
    on('POST', '/resources', (b) => ok({ ...(b as object) }, 201))
    const user = userEvent.setup()
    renderForm()
    await fillCreate(user)
    await user.click(screen.getByRole('button', { name: 'Create resource' }))
    await waitFor(() => expect(writes()).toHaveLength(1))
    expect(body(writes()[0])).toMatchObject({
      name: 'Mail',
      username: null,
      uri: null,
      description: null,
      type: 'username-password-uri',
      folderId: null,
      tagIds: [],
    })
  })

  it('after an unconfirmed save, a retry reuses the same id; 409 /id + GET 200 means it landed (no duplicate)', async () => {
    serveLists()
    // 1st POST: the server committed, but the reply was lost (proxy 504).
    on('POST', '/resources', () => fail(504))
    // Retry: the id now exists → 409 on /id.
    on('POST', '/resources', () => fail(409, '/id'))
    const user = userEvent.setup()
    renderForm()
    await fillRequired(user)
    await user.type(screen.getByLabelText(/^Password/), NEW_PW)

    await user.click(screen.getByRole('button', { name: 'Create resource' }))
    expect(await screen.findByText(FORM_MESSAGES.unconfirmed)).toBeInTheDocument()
    const firstId = String(body(writes()[0]).id)
    on('GET', `/resources/${firstId}`, () => ok({ id: firstId, name: 'Mail' }))

    await user.click(screen.getByRole('button', { name: 'Create resource' }))
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent(
        `/resources/${firstId} | ${FORM_MESSAGES.recovered}`,
      ),
    )
    const posts = writes()
    expect(posts).toHaveLength(2)
    expect(body(posts[1]).id).toBe(firstId)
    // Re-encrypted for the retry: a fresh IV.
    expect(body(posts[1]).secretIv).not.toBe(body(posts[0]).secretIv)
    expect(recorded.map((r) => `${r.method} ${r.path}`)).toContain(`GET /resources/${firstId}`)
  })

  it('on 409 /id + GET 404 (a real collision), retries under a new id, re-encrypted', async () => {
    serveLists()
    on('POST', '/resources', () => fail(409, '/id'))
    on('POST', '/resources', (b) => ok({ ...(b as object) }, 201))
    const user = userEvent.setup()
    // The first id is known in advance so the 404 can be routed.
    const ids = [RESOURCE_ID, '6f1d2c3b-4a59-4e8d-8c7b-1a2b3c4d5e6f']
    vi.spyOn(crypto, 'randomUUID').mockImplementation(
      () => ids.shift() as `${string}-${string}-${string}-${string}-${string}`,
    )
    on('GET', `/resources/${RESOURCE_ID}`, () => fail(404))
    renderForm()
    await fillRequired(user)
    await user.type(screen.getByLabelText(/^Password/), NEW_PW)
    await user.click(screen.getByRole('button', { name: 'Create resource' }))

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/vault'))
    const posts = writes()
    expect(posts.map((p) => body(p).id)).toEqual([
      RESOURCE_ID,
      '6f1d2c3b-4a59-4e8d-8c7b-1a2b3c4d5e6f',
    ])
    const retry = body(posts[1])
    expect(await decryptResourceSecret(vaultKey, String(retry.id), blobOf(retry))).toEqual({
      v: 1,
      password: NEW_PW,
    })
  })

  it('maps a server 400 on /name to the name field', async () => {
    serveLists()
    on('POST', '/resources', () => fail(400, '/name'))
    const user = userEvent.setup()
    renderForm()
    await fillCreate(user)
    await user.click(screen.getByRole('button', { name: 'Create resource' }))
    const name = screen.getByLabelText(/^Name/)
    await waitFor(() => expect(name).toHaveAttribute('aria-invalid', 'true'))
    expect(name).toHaveAccessibleDescription(FORM_MESSAGES.nameRequired)
  })

  it('shows a generic error for another 400 and keeps the entered values', async () => {
    serveLists()
    on('POST', '/resources', () => fail(400, ''))
    const user = userEvent.setup()
    renderForm()
    await fillCreate(user)
    await user.click(screen.getByRole('button', { name: 'Create resource' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(FORM_MESSAGES.rejected)
    expect(screen.getByLabelText(/^Name/)).toHaveValue('Mail')
  })

  it('cannot create without a vault key, and says why', async () => {
    serveLists()
    renderForm({ withKey: false })
    const submit = screen.getByRole('button', { name: 'Create resource' })
    expect(submit).toBeDisabled()
    expect(submit).toHaveAccessibleDescription(FORM_MESSAGES.noKey)
    expect(screen.getByLabelText(/^Password/)).toBeDisabled()
  })

  it('drops the typed password when the session locks', async () => {
    serveLists()
    const user = userEvent.setup()
    renderForm()
    await user.type(screen.getByLabelText(/^Password/), NEW_PW)
    expect(screen.getByLabelText(/^Password/)).toHaveValue(NEW_PW)
    await user.click(screen.getByRole('button', { name: 'test-lock' }))
    await waitFor(() => expect(screen.getByLabelText(/^Password/)).toHaveValue(''))
  })

  it('Cancel goes back to the vault without a request', async () => {
    serveLists()
    const user = userEvent.setup()
    renderForm()
    await user.click(screen.getByRole('link', { name: 'Cancel' }))
    expect(screen.getByTestId('where')).toHaveTextContent('/vault')
    expect(writes()).toEqual([])
  })
})

// ── Edit ────────────────────────────────────────────────────────────────────

describe('ResourceForm — edit', () => {
  it('prefills every field from GET /resources/:id', async () => {
    serveLists()
    const dto = await storedDto()
    on('GET', `/resources/${RESOURCE_ID}`, () => ok(dto))
    renderForm({ resourceId: RESOURCE_ID })

    const name = await screen.findByDisplayValue('GitHub')
    expect(name).toBe(screen.getByLabelText(/^Name/))
    expect(screen.getByLabelText('Username')).toHaveValue('octo-user')
    expect(screen.getByLabelText('URI')).toHaveValue('https://git.example.test/login')
    expect(screen.getByLabelText('Description')).toHaveValue('Work account')
    expect(screen.getByLabelText('Resource type')).toHaveValue('password-and-description')
    await waitFor(() => expect(screen.getByLabelText('Folder')).toHaveValue('f-infra'))
    expect(await screen.findByRole('checkbox', { name: 'prod' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: '2fa' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'legacy' })).not.toBeChecked()
    // The password is never prefilled; the field is for a NEW password.
    expect(screen.getByLabelText('New password')).toHaveValue('')
    expect(screen.getByLabelText('New password')).toHaveAccessibleDescription(
      FORM_MESSAGES.keepPassword,
    )
    expect(document.body.textContent).not.toContain(OLD_PW)
  })

  it('a metadata-only edit PATCHes only the changed fields, with no secret field', async () => {
    serveLists()
    on('GET', `/resources/${RESOURCE_ID}`, async () => ok(await storedDto()))
    on('PATCH', `/resources/${RESOURCE_ID}`, (b) => ok({ id: RESOURCE_ID, ...(b as object) }))
    const user = userEvent.setup()
    renderForm({ resourceId: RESOURCE_ID })
    await screen.findByDisplayValue('GitHub')
    await screen.findByRole('checkbox', { name: 'prod' })

    const name = screen.getByLabelText(/^Name/)
    await user.clear(name)
    await user.type(name, 'GitLab')
    await user.click(screen.getByRole('checkbox', { name: '2fa' }))
    await user.selectOptions(screen.getByLabelText('Folder'), '')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/vault'))
    expect(writes()).toHaveLength(1)
    expect(body(writes()[0])).toEqual({ name: 'GitLab', folderId: null, tagIds: ['t-prod'] })
  })

  it('a new password is re-encrypted under the same id with a fresh IV, keeping unknown keys', async () => {
    serveLists()
    const dto = await storedDto({}, { notes: 'kept as-is' })
    on('GET', `/resources/${RESOURCE_ID}`, () => ok(dto))
    on('PATCH', `/resources/${RESOURCE_ID}`, (b) => ok({ id: RESOURCE_ID, ...(b as object) }))
    const user = userEvent.setup()
    renderForm({ resourceId: RESOURCE_ID })
    await screen.findByDisplayValue('GitHub')

    await user.type(screen.getByLabelText('New password'), NEW_PW)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/vault'))
    const patch = body(writes()[0])
    expect(Object.keys(patch).sort()).toEqual(['secretCiphertext', 'secretIv', 'secretTag'])
    expect(patch.secretIv).not.toBe(dto.secretIv)
    expect(JSON.stringify(patch)).not.toContain(NEW_PW)
    expect(await decryptResourceSecret(vaultKey, RESOURCE_ID, blobOf(patch))).toEqual({
      v: 1,
      password: NEW_PW,
      notes: 'kept as-is',
    })
  })

  it('does not overwrite a secret it cannot decrypt', async () => {
    serveLists()
    const foreign = await storedDto()
    // Same blob, bound to another id: the tag check fails under RESOURCE_ID.
    const other = await encryptResourceSecret(vaultKey, '6f1d2c3b-4a59-4e8d-8c7b-1a2b3c4d5e6f', {
      v: 1,
      password: OLD_PW,
    })
    const bad = {
      ...foreign,
      secretCiphertext: other.ciphertext,
      secretIv: other.iv,
      secretTag: other.tag,
    }
    on('GET', `/resources/${RESOURCE_ID}`, () => ok(bad))
    const user = userEvent.setup()
    renderForm({ resourceId: RESOURCE_ID })
    await screen.findByDisplayValue('GitHub')
    await user.type(screen.getByLabelText('New password'), NEW_PW)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(FORM_MESSAGES.decrypt)
    expect(writes()).toEqual([])
  })

  it('with no change, sends nothing and goes back to the vault', async () => {
    serveLists()
    on('GET', `/resources/${RESOURCE_ID}`, async () => ok(await storedDto()))
    const user = userEvent.setup()
    renderForm({ resourceId: RESOURCE_ID })
    await screen.findByDisplayValue('GitHub')
    await screen.findByRole('checkbox', { name: 'prod' })
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/vault'))
    expect(writes()).toEqual([])
  })

  it('keeps the secret triple out of the query cache', async () => {
    serveLists()
    const dto = await storedDto()
    on('GET', `/resources/${RESOURCE_ID}`, () => ok(dto))
    const { queryClient } = renderForm({ resourceId: RESOURCE_ID })
    await screen.findByDisplayValue('GitHub')
    const cached = JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    )
    expect(cached).not.toContain(dto.secretCiphertext)
    expect(cached).not.toContain(dto.secretIv)
    expect(cached).not.toContain(dto.secretTag)
  })

  it('shows "not found" for an id that is not a canonical UUID, without any request for it', async () => {
    serveLists()
    renderForm({ resourceId: 'res-123' })
    expect(await screen.findByText(FORM_MESSAGES.notFound)).toBeInTheDocument()
    expect(recorded.some((r) => r.path.startsWith('/resources'))).toBe(false)
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
  })

  it('shows "not found" on a 404, and a retry on another failure', async () => {
    serveLists()
    on('GET', `/resources/${RESOURCE_ID}`, () => fail(500))
    on('GET', `/resources/${RESOURCE_ID}`, async () => ok(await storedDto()))
    const user = userEvent.setup()
    renderForm({ resourceId: RESOURCE_ID })
    expect(await screen.findByText(FORM_MESSAGES.loadFailed)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByDisplayValue('GitHub')).toBeInTheDocument()
  })

  it('a 404 on load says the resource does not exist', async () => {
    serveLists()
    on('GET', `/resources/${RESOURCE_ID}`, () => fail(404))
    renderForm({ resourceId: RESOURCE_ID })
    expect(await screen.findByText(FORM_MESSAGES.notFound)).toBeInTheDocument()
  })
})

// ── Accessibility ───────────────────────────────────────────────────────────

describe('ResourceForm — accessibility', () => {
  it('has no axe violations: create, with the generator open and a name error', async () => {
    serveLists()
    const user = userEvent.setup()
    renderForm()
    await screen.findByRole('checkbox', { name: 'prod' })
    let results = await runAxe()
    expect(results.violations, formatViolations(results)).toEqual([])

    await user.click(screen.getByRole('button', { name: 'Generate password' }))
    await user.click(screen.getByRole('button', { name: 'Create resource' }))
    results = await runAxe()
    expect(results.violations, formatViolations(results)).toEqual([])
  })

  it('has no axe violations: edit', async () => {
    serveLists()
    on('GET', `/resources/${RESOURCE_ID}`, async () => ok(await storedDto()))
    renderForm({ resourceId: RESOURCE_ID })
    await screen.findByDisplayValue('GitHub')
    await screen.findByRole('checkbox', { name: 'prod' })
    const results = await runAxe()
    expect(results.violations, formatViolations(results)).toEqual([])
  })
})

// Silence "act" noise from late query settles in teardown.
afterEach(async () => {
  await act(async () => {})
})
