/** @license
 * Optimistic resource edit, end to end in the UI — FE-003i (t_c7258993).
 *
 * Real route table (RequireAuth, AppShell, VaultPage, ResourceForm), real
 * QueryClient, real crypto (a non-extractable AES-GCM vault key and the shipped
 * ADR-010 primitives). Only the HTTP layer is a stub, and the PATCH answer is
 * held back so the test can look at the screen while the save is in flight.
 *
 * Acceptance criterion 2: "Optimistic updates for UI responsiveness, rollback
 * on API error". Security part of criterion 1 for the edit flow: the plaintext
 * password never reaches Web Storage, IndexedDB, the query cache or the
 * optimistic overlay, and the overlay/notices end with the session.
 *
 * AR-4: synthetic data only (example.test hosts, short generated literals).
 */

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { decryptResourceSecret, encryptResourceSecret } from '@password-manager/crypto/client'
import { buildRoutes } from '../routes'
import { authenticatedTestSession } from '../auth/testSession'
import { EDIT_MESSAGES } from '../api/optimisticEdit'
import { useResourceSaveStore } from '../stores/resourceSaveStore'
import { formatViolations, runAxe } from '../a11y/axe'

const RESOURCE_ID = '3c9d8e7f-6a5b-4c3d-9e2f-1a0b9c8d7e6f'
const OLD_PW = 'old-pw-5t'
const NEW_PW = 'Synth-pw-2r7w'

let vaultKey: CryptoKey

beforeAll(async () => {
  vaultKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
})

// ── HTTP stub ────────────────────────────────────────────────────────────────

function envelope(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => ({
      header: {
        id: 'h',
        status: status < 400 ? 'success' : 'error',
        servertime: '',
        action: 'x',
        code: status,
        message: status < 400 ? undefined : 'rule',
      },
      body: status < 400 ? body : { errors: [{ code: 'E', field: '', message: 'rule' }] },
    }),
  } as unknown as Response
}

let server: Record<string, unknown>
let patchAnswer: Promise<Response>
let releasePatch: (r: Response | Error) => void
let calls: Array<{ method: string; path: string; body: unknown }>

async function storedResource(name = 'Mail') {
  const blob = await encryptResourceSecret(vaultKey, RESOURCE_ID, { v: 1, password: OLD_PW })
  return {
    id: RESOURCE_ID,
    name,
    username: 'mail-user',
    uri: 'https://mail.example.test',
    description: null,
    type: 'username-password-uri',
    secretCiphertext: blob.ciphertext,
    secretIv: blob.iv,
    secretTag: blob.tag,
    folderId: null,
    tagIds: [],
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
  }
}

function holdPatch() {
  patchAnswer = new Promise<Response>((resolve, reject) => {
    releasePatch = (r) => (r instanceof Error ? reject(r) : resolve(r))
  })
}

async function fetchImpl(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input)
  const method = init?.method ?? 'GET'
  const path = url.replace(/^\/api\/v1/, '').replace(/\?.*$/, '')
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
  calls.push({ method, path, body })
  if (method === 'PATCH' && path === `/resources/${RESOURCE_ID}`) {
    const answer = await patchAnswer
    if (answer.ok) Object.assign(server, body)
    return answer
  }
  if (method === 'GET' && path === `/resources/${RESOURCE_ID}`) return envelope(server)
  if (method === 'GET' && path === '/resources') {
    return envelope({ data: [server], pagination: { page: 1, perPage: 20 } })
  }
  if (method === 'GET') return envelope({ data: [], pagination: { page: 1, perPage: 100 } })
  throw new Error(`unrouted ${method} ${path}`)
}

let indexedDbOpen: ReturnType<typeof vi.fn>

beforeEach(async () => {
  server = await storedResource()
  calls = []
  holdPatch()
  vi.stubGlobal('fetch', vi.fn(fetchImpl))
  // jsdom has no IndexedDB: install a spy so any use of it is caught.
  indexedDbOpen = vi.fn()
  vi.stubGlobal('indexedDB', { open: indexedDbOpen, deleteDatabase: vi.fn() })
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(async () => {
  await act(async () => {
    useResourceSaveStore.getState().reset()
  })
  vi.unstubAllGlobals()
})

function renderApp(start = `/resources/${RESOURCE_ID}`) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  })
  const router = createMemoryRouter(
    buildRoutes({ initialSession: { ...authenticatedTestSession(), vaultKey } }),
    { initialEntries: [start] },
  )
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { queryClient, router }
}

async function renameTo(user: ReturnType<typeof userEvent.setup>, name: string) {
  const field = await screen.findByDisplayValue('Mail')
  await user.clear(field)
  await user.type(field, name)
  await user.click(screen.getByRole('button', { name: 'Save changes' }))
}

function patches() {
  return calls.filter((c) => c.method === 'PATCH')
}

// ── Optimistic apply + confirm ──────────────────────────────────────────────

describe('optimistic edit — apply and confirm', () => {
  it('is back on the vault with the new name before the PATCH answers; confirmed, it stays', async () => {
    const user = userEvent.setup()
    const { router } = renderApp()
    await renameTo(user, 'Mailbox')

    // The PATCH is still held back: the list already shows the new name.
    await waitFor(() => expect(router.state.location.pathname).toBe('/vault'))
    const row = (await screen.findByRole('link', { name: 'Open Mailbox' })).closest('tr')!
    expect(within(row).getByText('Saving…')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Open Mail' })).toBeNull()
    expect(patches()).toHaveLength(1)
    expect(patches()[0].body).toEqual({ name: 'Mailbox' })

    await act(async () => releasePatch(envelope({ ...server, name: 'Mailbox' })))

    await waitFor(() => expect(screen.queryByText('Saving…')).toBeNull())
    expect(screen.getByRole('link', { name: 'Open Mailbox' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a refetch of the list during the save does not wipe the optimistic value', async () => {
    const user = userEvent.setup()
    renderApp()
    await renameTo(user, 'Mailbox')
    await screen.findByRole('link', { name: 'Open Mailbox' })

    await user.click(screen.getByRole('button', { name: 'Refresh resource list' }))
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'GET' && c.path === '/resources').length).toBe(2),
    )
    expect(screen.getByRole('link', { name: 'Open Mailbox' })).toBeInTheDocument()
    await act(async () => releasePatch(envelope({ ...server, name: 'Mailbox' })))
  })

  it('the detail window shows the pending name too', async () => {
    const user = userEvent.setup()
    renderApp()
    await renameTo(user, 'Mailbox')
    await user.click(await screen.findByRole('button', { name: 'View Mailbox' }))
    expect(await screen.findByRole('dialog', { name: 'Mailbox' })).toBeInTheDocument()
    await act(async () => releasePatch(envelope({ ...server, name: 'Mailbox' })))
  })
})

// ── Rollback ────────────────────────────────────────────────────────────────

describe('optimistic edit — rollback on API error', () => {
  it('403: the old name comes back and an alert says why, with a link to edit again', async () => {
    const user = userEvent.setup()
    const { router } = renderApp()
    await renameTo(user, 'Mailbox')
    await screen.findByRole('link', { name: 'Open Mailbox' })

    await act(async () => releasePatch(envelope(null, 403)))

    expect(await screen.findByRole('link', { name: 'Open Mail' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Open Mailbox' })).toBeNull()
    expect(screen.queryByText('Saving…')).toBeNull()
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(EDIT_MESSAGES.forbidden('Mail'))

    await user.click(within(alert).getByRole('link', { name: 'Edit Mail again' }))
    expect(router.state.location.pathname).toBe(`/resources/${RESOURCE_ID}`)
  })

  it('no reply: rolled back and refetched; the alert does not claim it was not saved', async () => {
    const user = userEvent.setup()
    renderApp()
    await renameTo(user, 'Mailbox')
    await screen.findByRole('link', { name: 'Open Mailbox' })
    const listGets = () => calls.filter((c) => c.method === 'GET' && c.path === '/resources')
    const before = listGets().length

    await act(async () => releasePatch(new TypeError('Failed to fetch')))

    expect(await screen.findByRole('alert')).toHaveTextContent(EDIT_MESSAGES.unconfirmed('Mail'))
    await waitFor(() => expect(listGets().length).toBeGreaterThan(before))
    expect(await screen.findByRole('link', { name: 'Open Mail' })).toBeInTheDocument()
  })

  it('404: says the resource is gone, with no edit-again link; Dismiss removes the alert', async () => {
    const user = userEvent.setup()
    renderApp()
    await renameTo(user, 'Mailbox')
    await screen.findByRole('link', { name: 'Open Mailbox' })

    await act(async () => releasePatch(envelope(null, 404)))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(EDIT_MESSAGES.gone('Mail'))
    expect(within(alert).queryByRole('link')).toBeNull()
    await user.click(within(alert).getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

// ── Accessibility ───────────────────────────────────────────────────────────

describe('optimistic edit — accessibility', () => {
  it('has no axe violations with a row being saved, then with a rollback notice', async () => {
    const user = userEvent.setup()
    renderApp()
    await renameTo(user, 'Mailbox')
    await screen.findByText('Saving…')
    let results = await runAxe()
    expect(results.violations, formatViolations(results)).toEqual([])

    await act(async () => releasePatch(envelope(null, 403)))
    await screen.findByRole('alert')
    results = await runAxe()
    expect(results.violations, formatViolations(results)).toEqual([])
  })
})

// ── Security ────────────────────────────────────────────────────────────────

describe('optimistic edit — secret handling (SEC-001, AR-2)', () => {
  it('a password change is encrypted on the form; the plaintext reaches no storage, cache or overlay', async () => {
    const user = userEvent.setup()
    const { queryClient, router } = renderApp()
    await screen.findByDisplayValue('Mail')
    await user.type(screen.getByLabelText('New password'), NEW_PW)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(router.state.location.pathname).toBe('/vault'))
    // While the PATCH is in flight: the body is ciphertext only.
    const sent = patches()[0].body as Record<string, string>
    expect(Object.keys(sent).sort()).toEqual(['secretCiphertext', 'secretIv', 'secretTag'])
    expect(JSON.stringify(sent)).not.toContain(NEW_PW)
    expect(
      await decryptResourceSecret(vaultKey, RESOURCE_ID, {
        ciphertext: sent.secretCiphertext,
        iv: sent.secretIv,
        tag: sent.secretTag,
      }),
    ).toEqual({ v: 1, password: NEW_PW })

    const overlay = JSON.stringify(useResourceSaveStore.getState())
    expect(overlay).not.toContain(NEW_PW)
    expect(overlay).not.toContain(sent.secretCiphertext)
    const cache = JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    )
    expect(cache).not.toContain(NEW_PW)
    expect(cache).not.toContain(OLD_PW)
    expect(document.body.textContent).not.toContain(NEW_PW)

    await act(async () => releasePatch(envelope(null, 500)))
    await screen.findByRole('alert')
    expect(JSON.stringify(useResourceSaveStore.getState())).not.toContain(NEW_PW)
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
    expect(indexedDbOpen).not.toHaveBeenCalled()
  })

  it('locking the vault drops the pending overlay and the notices', async () => {
    const user = userEvent.setup()
    renderApp()
    await renameTo(user, 'Mailbox')
    await screen.findByRole('link', { name: 'Open Mailbox' })
    act(() => {
      useResourceSaveStore.getState().notify({
        resourceId: RESOURCE_ID,
        resourceName: 'Mail',
        message: 'earlier',
        canEditAgain: true,
      })
    })
    expect(screen.getByRole('alert')).toHaveTextContent('earlier')
    calls = []

    await user.click(screen.getByRole('button', { name: 'Lock vault' }))

    await waitFor(() => expect(useResourceSaveStore.getState().pending).toEqual({}))
    expect(useResourceSaveStore.getState().notices).toEqual([])
    await act(async () => releasePatch(envelope({ ...server, name: 'Mailbox' })))
  })
})

// ── A PATCH that fails after the session ended (QA probes, verdict 1418) ─────
//
// Lock / sign-out do not abort the request in flight. Its late failure must
// not leave a notice (resource name = plaintext metadata) for whoever unlocks
// or signs in next (SEC-001 D6). Adapted from qa attachment 369.

const LATE_FAILURES = [
  ['403', () => envelope(null, 403)],
  ['500', () => envelope(null, 500)],
  ['network', () => new Error('network down')],
] as const

async function lockVault(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Lock vault' }))
}

async function signOut(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { expanded: false, name: /account|user/i }))
  await user.click(screen.getByRole('button', { name: 'Sign out' }))
}

describe('optimistic edit — a failure that lands after the session ended', () => {
  for (const [endLabel, endSession] of [
    ['lock', lockVault],
    ['sign-out', signOut],
  ] as const) {
    for (const [label, answer] of LATE_FAILURES) {
      it(`${endLabel}, then PATCH ${label}: no notice and no overlay survive into the next session`, async () => {
        const user = userEvent.setup()
        const { queryClient } = renderApp()
        await renameTo(user, 'Mailbox')
        await screen.findByRole('link', { name: 'Open Mailbox' })
        await endSession(user)
        await waitFor(() => expect(useResourceSaveStore.getState().pending).toEqual({}))
        const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

        await act(async () => {
          releasePatch(answer())
          await new Promise((r) => setTimeout(r, 50))
        })

        expect(useResourceSaveStore.getState().notices).toEqual([])
        expect(useResourceSaveStore.getState().pending).toEqual({})
        expect(screen.queryByText(/Mail/)).toBeNull()
        // No refetch on behalf of the ended session either.
        expect(invalidate).not.toHaveBeenCalled()
      })
    }
  }
})
