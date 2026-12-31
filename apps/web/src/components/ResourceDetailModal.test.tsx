/** @license
 * Unit tests for ResourceDetailModal (FE-003d, t_79831815) — REAL crypto.
 *
 * The secret served by the stubbed API is produced with the shipped
 * `encryptResourceSecret` (ADR-010) under a freshly generated, non-extractable
 * AES-256-GCM key with the vault-key usages (encrypt, decrypt). The modal
 * decrypts it with the shipped `decryptResourceSecret`; nothing here fakes the
 * crypto. Only the HTTP layer is a stub.
 *
 * Covers the acceptance criterion "shows metadata, 'Reveal' button (fetches +
 * decrypts client-side), copy buttons", plus the security gate: the plaintext
 * lives in component state only — never in the DOM until revealed, never in
 * the query cache, never in Web Storage — and it is dropped on hide, close,
 * lock, and when a lock lands while a decryption is in flight.
 *
 * AR-4: synthetic data only (example.test hosts, short generated literals).
 */

import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { encryptResourceSecret } from '@password-manager/crypto/client'
import { SessionProvider, useSession } from '../auth/SessionProvider'
import { authenticatedTestSession } from '../auth/testSession'
import { formatViolations, runAxe } from '../a11y/axe'
import ResourceDetailModal from './ResourceDetailModal'

const RESOURCE_ID = '0b6c3f9e-2d41-4c8a-9f1e-7a5b3c2d1e0f'
const OTHER_ID = '6f1d2c3b-4a59-4e8d-8c7b-1a2b3c4d5e6f'
const PLAIN_PW = 'Synth-pw-4k9q'

let vaultKey: CryptoKey

beforeAll(async () => {
  vaultKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
})

interface Blob3 {
  ciphertext: string
  iv: string
  tag: string
}

async function sealFor(id: string, pw = PLAIN_PW): Promise<Blob3> {
  return encryptResourceSecret(vaultKey, id, { v: 1, password: pw })
}

function resourceDto(blob: Blob3, overrides: Record<string, unknown> = {}) {
  return {
    id: RESOURCE_ID,
    vaultId: 'vault-1',
    ownerId: 'user-1',
    name: 'GitHub',
    username: 'octo-user',
    uri: 'https://git.example.test/login',
    description: 'Work account',
    type: 'username-password-uri',
    secretCiphertext: blob.ciphertext,
    secretIv: blob.iv,
    secretTag: blob.tag,
    metadataEncrypted: false,
    metadataCiphertext: null,
    metadataIv: null,
    metadataTag: null,
    favorite: false,
    folderId: null,
    tagIds: [],
    permissionIds: [],
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-20T15:30:00.000Z',
    deleted: false,
    ...overrides,
  }
}

function envelope(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      header: {
        id: 'h1',
        status: 'success',
        servertime: new Date().toISOString(),
        action: 'GetResource',
        code: 200,
      },
      body,
    }),
  } as unknown as Response
}

function failure(status = 500): Response {
  return { ok: false, status, json: async () => ({ message: 'boom' }) } as unknown as Response
}

/** Exposes the session's clear() (what lock/expire do) to the test. */
function LockButton() {
  const { clear } = useSession()
  return (
    <button type="button" onClick={clear}>
      test-lock
    </button>
  )
}

interface RenderOptions {
  withKey?: boolean
  onClose?: () => void
}

function renderModal({ withKey = true, onClose = vi.fn() }: RenderOptions = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  })
  const session = { ...authenticatedTestSession(), vaultKey: withKey ? vaultKey : null }
  const router = createMemoryRouter(
    [
      {
        path: '/vault',
        element: (
          <SessionProvider initialSession={session}>
            <QueryClientProvider client={queryClient}>
              <main>
                <h1>Vault</h1>
                <LockButton />
                <ResourceDetailModal resourceId={RESOURCE_ID} onClose={onClose} />
              </main>
            </QueryClientProvider>
          </SessionProvider>
        ),
      },
    ],
    { initialEntries: ['/vault'] },
  )
  render(<RouterProvider router={router} />)
  return { queryClient, onClose }
}

let fetchStub: ReturnType<typeof vi.fn>

function getCalls(): string[] {
  return fetchStub.mock.calls.map((c) => String(c[0]))
}

beforeEach(() => {
  fetchStub = vi.fn()
  vi.stubGlobal('fetch', fetchStub)
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function openWithMetadata(blob?: Blob3, options: RenderOptions = {}) {
  const sealed = blob ?? (await sealFor(RESOURCE_ID))
  fetchStub.mockResolvedValueOnce(envelope(resourceDto(sealed)))
  const utils = renderModal(options)
  const dialog = await screen.findByRole('dialog', { name: 'GitHub' })
  return { ...utils, dialog, sealed }
}

describe('ResourceDetailModal — metadata', () => {
  it('loads GET /api/v1/resources/:id and shows the metadata, with the password masked', async () => {
    const { dialog } = await openWithMetadata()

    expect(getCalls()).toEqual([`/api/v1/resources/${RESOURCE_ID}`])
    const d = within(dialog)
    expect(d.getByRole('heading', { name: 'GitHub', level: 2 })).toBeInTheDocument()
    expect(d.getByText('octo-user')).toBeInTheDocument()
    expect(d.getByText('https://git.example.test/login')).toBeInTheDocument()
    expect(d.getByText('Work account')).toBeInTheDocument()
    expect(d.getByText('Username, password, URI')).toBeInTheDocument()
    expect(d.getByText('Last updated')).toBeInTheDocument()
    expect(d.getByText('Created')).toBeInTheDocument()
    // Masked until revealed; the plaintext is nowhere in the document.
    expect(d.getByText('Password hidden')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(PLAIN_PW)
  })

  it('shows a dash for empty optional fields and hides their copy buttons', async () => {
    const sealed = await sealFor(RESOURCE_ID)
    fetchStub.mockResolvedValueOnce(
      envelope(resourceDto(sealed, { username: null, uri: null, description: null })),
    )
    renderModal()
    const dialog = await screen.findByRole('dialog', { name: 'GitHub' })
    expect(within(dialog).getAllByText('—').length).toBe(3)
    expect(within(dialog).queryByRole('button', { name: 'Copy username' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Copy URI' })).toBeNull()
  })

  it('shows an error with a retry when the metadata cannot be loaded', async () => {
    fetchStub.mockResolvedValueOnce(failure(500))
    renderModal()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Could not load this resource.')
    const sealed = await sealFor(RESOURCE_ID)
    fetchStub.mockResolvedValueOnce(envelope(resourceDto(sealed)))
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('dialog', { name: 'GitHub' })).toBeInTheDocument()
  })

  it('never keeps the secret triple in the query cache', async () => {
    const { queryClient, sealed } = await openWithMetadata()
    const cached = JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    )
    expect(cached).toContain('GitHub')
    expect(cached).not.toContain(sealed.ciphertext)
    expect(cached).not.toContain(sealed.tag)
    expect(cached).not.toContain('secretCiphertext')
  })
})

describe('ResourceDetailModal — Reveal', () => {
  it('fetches the resource again and decrypts the secret client-side', async () => {
    const { dialog } = await openWithMetadata()
    const fresh = await sealFor(RESOURCE_ID)
    fetchStub.mockResolvedValueOnce(envelope(resourceDto(fresh)))

    await userEvent.click(within(dialog).getByRole('button', { name: 'Reveal password' }))

    expect(await within(dialog).findByText(PLAIN_PW)).toBeInTheDocument()
    // Second GET: Reveal fetches at click time, it does not reuse cached data.
    expect(getCalls()).toEqual([
      `/api/v1/resources/${RESOURCE_ID}`,
      `/api/v1/resources/${RESOURCE_ID}`,
    ])
    expect(within(dialog).getByRole('button', { name: 'Hide password' })).toBeInTheDocument()
  })

  it('Hide drops the plaintext from the document again', async () => {
    const { dialog, sealed } = await openWithMetadata()
    fetchStub.mockResolvedValueOnce(envelope(resourceDto(sealed)))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reveal password' }))
    await within(dialog).findByText(PLAIN_PW)

    await userEvent.click(within(dialog).getByRole('button', { name: 'Hide password' }))

    expect(document.body.textContent).not.toContain(PLAIN_PW)
    expect(within(dialog).getByText('Password hidden')).toBeInTheDocument()
  })

  it('a ciphertext bound to another resource fails with the generic error and no plaintext', async () => {
    const { dialog } = await openWithMetadata()
    // Valid blob, but sealed with the AAD of a different resource id (ADR-010 §4).
    const moved = await sealFor(OTHER_ID)
    fetchStub.mockResolvedValueOnce(envelope(resourceDto(moved)))

    await userEvent.click(within(dialog).getByRole('button', { name: 'Reveal password' }))

    const alert = await within(dialog).findByRole('alert')
    expect(alert).toHaveTextContent('Could not decrypt this password.')
    expect(alert.textContent).not.toMatch(/tag|aad|operation|json/i)
    expect(document.body.textContent).not.toContain(PLAIN_PW)
    expect(within(dialog).getByText('Password hidden')).toBeInTheDocument()
  })

  it('a tampered tag fails with the generic error', async () => {
    const { dialog, sealed } = await openWithMetadata()
    const flipped = sealed.tag.startsWith('A')
      ? `B${sealed.tag.slice(1)}`
      : `A${sealed.tag.slice(1)}`
    fetchStub.mockResolvedValueOnce(envelope(resourceDto({ ...sealed, tag: flipped })))

    await userEvent.click(within(dialog).getByRole('button', { name: 'Reveal password' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not decrypt this password.',
    )
  })

  it('a failed fetch on Reveal shows a load error, not a decryption error', async () => {
    const { dialog } = await openWithMetadata()
    fetchStub.mockResolvedValueOnce(failure(500))

    await userEvent.click(within(dialog).getByRole('button', { name: 'Reveal password' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not load the password. Try again.',
    )
  })

  it('without a vault key, Reveal and Copy password are disabled and say why', async () => {
    const { dialog } = await openWithMetadata(undefined, { withKey: false })
    const d = within(dialog)
    expect(d.getByRole('button', { name: 'Reveal password' })).toBeDisabled()
    expect(d.getByRole('button', { name: 'Copy password' })).toBeDisabled()
    expect(d.getByText('Unlock your vault to reveal or copy the password.')).toBeInTheDocument()
    expect(getCalls()).toHaveLength(1)
  })
})

describe('ResourceDetailModal — decryption logic (FE-003j, t_70373f4b)', () => {
  const DECRYPT_ERROR = 'Could not decrypt this password.'

  async function revealWith(body: unknown) {
    const { dialog } = await openWithMetadata()
    fetchStub.mockResolvedValueOnce(envelope(body))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reveal password' }))
    return dialog
  }

  it('decrypts with the id it was opened for, not the id in the reply (AAD)', async () => {
    // Sealed for RESOURCE_ID; the reply claims OTHER_ID. The AAD is the id the
    // modal asked for, so the secret still opens.
    const dialog = await revealWith(resourceDto(await sealFor(RESOURCE_ID), { id: OTHER_ID }))
    expect(await within(dialog).findByText(PLAIN_PW)).toBeInTheDocument()
  })

  it('a reply that names the other resource cannot make its secret open here', async () => {
    // Sealed for OTHER_ID and the reply says OTHER_ID: still refused under RESOURCE_ID.
    const dialog = await revealWith(resourceDto(await sealFor(OTHER_ID), { id: OTHER_ID }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(DECRYPT_ERROR)
    expect(document.body.textContent).not.toContain(PLAIN_PW)
  })

  it('a secret sealed under another vault key fails with the generic error', async () => {
    const otherKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ])
    const foreign = await encryptResourceSecret(otherKey, RESOURCE_ID, { v: 1, password: PLAIN_PW })
    const dialog = await revealWith(resourceDto(foreign))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(DECRYPT_ERROR)
    expect(document.body.textContent).not.toContain(PLAIN_PW)
    expect(within(dialog).getByText('Password hidden')).toBeInTheDocument()
  })

  it.each<[string, (b: Blob3) => Blob3]>([
    ['a truncated IV', (b) => ({ ...b, iv: b.iv.slice(0, 8) })],
    ['an empty tag', (b) => ({ ...b, tag: '' })],
    ['a ciphertext that is not base64', (b) => ({ ...b, ciphertext: '%%%not-b64%%%' })],
  ])('a malformed blob (%s) fails with the same generic error', async (_label, mangle) => {
    const dialog = await revealWith(resourceDto(mangle(await sealFor(RESOURCE_ID))))
    const alert = await within(dialog).findByRole('alert')
    expect(alert).toHaveTextContent(DECRYPT_ERROR)
    expect(alert.textContent).not.toMatch(/base64|iv|tag|length|operation/i)
  })

  it('a successful retry after a decryption error clears the error', async () => {
    const dialog = await revealWith(resourceDto(await sealFor(OTHER_ID)))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(DECRYPT_ERROR)

    fetchStub.mockResolvedValueOnce(envelope(resourceDto(await sealFor(RESOURCE_ID))))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reveal password' }))

    expect(await within(dialog).findByText(PLAIN_PW)).toBeInTheDocument()
    expect(within(dialog).queryByRole('alert')).toBeNull()
  })
})

describe('ResourceDetailModal — copy buttons', () => {
  it('copies the username and the URI', async () => {
    const user = userEvent.setup()
    const { dialog } = await openWithMetadata()

    await user.click(within(dialog).getByRole('button', { name: 'Copy username' }))
    expect(await navigator.clipboard.readText()).toBe('octo-user')
    expect(within(dialog).getByText('Username copied.')).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Copy URI' }))
    expect(await navigator.clipboard.readText()).toBe('https://git.example.test/login')
    expect(within(dialog).getByText('URI copied.')).toBeInTheDocument()
  })

  it('copies the password without ever showing it', async () => {
    const user = userEvent.setup()
    const { dialog, sealed } = await openWithMetadata()
    fetchStub.mockResolvedValueOnce(envelope(resourceDto(sealed)))

    await user.click(within(dialog).getByRole('button', { name: 'Copy password' }))

    expect(await within(dialog).findByText('Password copied.')).toBeInTheDocument()
    expect(await navigator.clipboard.readText()).toBe(PLAIN_PW)
    expect(getCalls()).toHaveLength(2)
    expect(document.body.textContent).not.toContain(PLAIN_PW)
  })

  it('copies an already revealed password without a new request', async () => {
    const user = userEvent.setup()
    const { dialog, sealed } = await openWithMetadata()
    fetchStub.mockResolvedValueOnce(envelope(resourceDto(sealed)))
    await user.click(within(dialog).getByRole('button', { name: 'Reveal password' }))
    await within(dialog).findByText(PLAIN_PW)

    await user.click(within(dialog).getByRole('button', { name: 'Copy password' }))

    expect(await navigator.clipboard.readText()).toBe(PLAIN_PW)
    expect(getCalls()).toHaveLength(2)
  })

  it('reports a clipboard failure', async () => {
    const user = userEvent.setup()
    const { dialog } = await openWithMetadata()
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'))

    await user.click(within(dialog).getByRole('button', { name: 'Copy username' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not copy to the clipboard.',
    )
  })

  it('a decryption failure on Copy password copies nothing', async () => {
    const user = userEvent.setup()
    const { dialog } = await openWithMetadata()
    await navigator.clipboard.writeText('before')
    fetchStub.mockResolvedValueOnce(envelope(resourceDto(await sealFor(OTHER_ID))))

    await user.click(within(dialog).getByRole('button', { name: 'Copy password' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not decrypt this password.',
    )
    expect(await navigator.clipboard.readText()).toBe('before')
  })
})

describe('ResourceDetailModal — secret lifetime (security gate)', () => {
  it('drops the revealed plaintext when the session locks', async () => {
    const { dialog, sealed } = await openWithMetadata()
    fetchStub.mockResolvedValueOnce(envelope(resourceDto(sealed)))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reveal password' }))
    await within(dialog).findByText(PLAIN_PW)

    await userEvent.click(screen.getByRole('button', { name: 'test-lock' }))

    await waitFor(() => expect(document.body.textContent).not.toContain(PLAIN_PW))
  })

  it('discards a decryption that completes after the session locked', async () => {
    const { dialog, sealed } = await openWithMetadata()
    let release!: (r: Response) => void
    fetchStub.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve
        }),
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reveal password' }))
    await userEvent.click(screen.getByRole('button', { name: 'test-lock' }))

    await act(async () => {
      release(envelope(resourceDto(sealed)))
      await new Promise((r) => setTimeout(r, 20))
    })

    expect(document.body.textContent).not.toContain(PLAIN_PW)
  })

  // QA verdict #1331 (attachment 331): the stillValid(key) guard before the
  // clipboard write is the only thing that keeps a plaintext password off the
  // system clipboard — which outlives the lock — when a lock or a close lands
  // while Copy password is still fetching/decrypting. Both tests go red if
  // that guard is removed (negative control in tests/evidence/t_79831815/).
  async function startPendingCopyPassword() {
    const user = userEvent.setup() // installs the clipboard stub
    const { dialog, sealed } = await openWithMetadata()
    await navigator.clipboard.writeText('clip-sentinel')
    let release!: (r: Response) => void
    fetchStub.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve
        }),
    )
    const writeSpy = vi.spyOn(navigator.clipboard, 'writeText')
    await user.click(within(dialog).getByRole('button', { name: 'Copy password' }))
    return { sealed, user, writeSpy, release: (r: Response) => release(r) }
  }

  it('Copy password: a lock during the decryption puts nothing on the clipboard', async () => {
    const { sealed, user, writeSpy, release } = await startPendingCopyPassword()
    await user.click(screen.getByRole('button', { name: 'test-lock' }))

    await act(async () => {
      release(envelope(resourceDto(sealed)))
      await new Promise((r) => setTimeout(r, 50))
    })

    expect(writeSpy).not.toHaveBeenCalled()
    expect(await navigator.clipboard.readText()).toBe('clip-sentinel')
    expect(document.body.textContent).not.toContain('Password copied.')
    expect(document.body.textContent).not.toContain(PLAIN_PW)
  })

  it('Copy password: closing the modal during the decryption puts nothing on the clipboard', async () => {
    const { sealed, writeSpy, release } = await startPendingCopyPassword()
    cleanup() // the modal is unmounted, as VaultPage does on close

    await act(async () => {
      release(envelope(resourceDto(sealed)))
      await new Promise((r) => setTimeout(r, 50))
    })

    expect(writeSpy).not.toHaveBeenCalled()
    expect(await navigator.clipboard.readText()).toBe('clip-sentinel')
  })

  it('writes nothing to localStorage or sessionStorage', async () => {
    const user = userEvent.setup()
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const { dialog, sealed } = await openWithMetadata()
    fetchStub.mockResolvedValueOnce(envelope(resourceDto(sealed)))
    await user.click(within(dialog).getByRole('button', { name: 'Reveal password' }))
    await within(dialog).findByText(PLAIN_PW)
    await user.click(within(dialog).getByRole('button', { name: 'Copy password' }))

    expect(setItem).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
  })

  it('never opens IndexedDB while revealing and copying (FE-003i)', async () => {
    // jsdom has no IndexedDB: install a spy so any use of it is caught
    // (removed by the afterEach unstubAllGlobals).
    const open = vi.fn()
    vi.stubGlobal('indexedDB', { open, deleteDatabase: vi.fn() })
    const user = userEvent.setup()
    const { dialog, sealed } = await openWithMetadata()
    fetchStub.mockResolvedValueOnce(envelope(resourceDto(sealed)))
    await user.click(within(dialog).getByRole('button', { name: 'Reveal password' }))
    await within(dialog).findByText(PLAIN_PW)
    await user.click(within(dialog).getByRole('button', { name: 'Copy password' }))
    expect(open).not.toHaveBeenCalled()
  })

  it('never logs the plaintext', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    )
    const { dialog, sealed } = await openWithMetadata()
    fetchStub.mockResolvedValueOnce(envelope(resourceDto(sealed)))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reveal password' }))
    await within(dialog).findByText(PLAIN_PW)

    for (const spy of spies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(PLAIN_PW)
    }
  })

  it('marks the revealed password as not translatable', async () => {
    const { dialog, sealed } = await openWithMetadata()
    fetchStub.mockResolvedValueOnce(envelope(resourceDto(sealed)))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reveal password' }))
    const shown = await within(dialog).findByText(PLAIN_PW)
    expect(shown.closest('[translate="no"]')).not.toBeNull()
    // Not a live region: screen readers read it on demand, never announce it.
    expect(shown.closest('[aria-live]')).toBeNull()
  })
})

describe('ResourceDetailModal — dialog behaviour and accessibility', () => {
  it('moves focus into the dialog and closes on Escape and on the Close button', async () => {
    const onClose = vi.fn()
    const { dialog } = await openWithMetadata(undefined, { onClose })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog.contains(document.activeElement)).toBe(true)

    await userEvent.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)

    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('keeps Tab focus inside the dialog', async () => {
    const { dialog } = await openWithMetadata()
    for (let i = 0; i < 12; i++) {
      await userEvent.tab()
      expect(dialog.contains(document.activeElement)).toBe(true)
    }
    for (let i = 0; i < 12; i++) {
      await userEvent.tab({ shift: true })
      expect(dialog.contains(document.activeElement)).toBe(true)
    }
  })

  it('has no axe violations or incomplete results, masked and revealed', async () => {
    // In the app, RouteFocusManager sets the title; this harness renders no routes.
    document.title = 'Vault · Password Manager'
    const { dialog, sealed } = await openWithMetadata()
    let results = await runAxe()
    expect(results.violations, formatViolations(results)).toEqual([])
    expect(results.incomplete.map((r) => r.id)).toEqual([])

    fetchStub.mockResolvedValueOnce(envelope(resourceDto(sealed)))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reveal password' }))
    await within(dialog).findByText(PLAIN_PW)
    results = await runAxe()
    expect(results.violations, formatViolations(results)).toEqual([])
    expect(results.incomplete.map((r) => r.id)).toEqual([])
  })
})
