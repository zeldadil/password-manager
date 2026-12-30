/**
 * Unit tests for the pm-v1 unlock form + in-memory vault key (FE-OPB-1, t_2d3834a5).
 *
 * The derivation itself is faked (deterministic stand-ins from testPmV1.ts) so
 * the UI states can be driven precisely; the real crypto runs in pmV1.test.ts
 * and in tests/integration/web/. Everything else is the shipped code: the
 * pmV1 client, MasterPasswordForm, SessionProvider.
 *
 * Covers:
 *  - AC2: two steps (prelogin, then unlock); the unwrapped vault key lands in
 *    SessionProvider only; never in localStorage / sessionStorage / IndexedDB;
 *    cleared on lock and on sign-out (and kept across a token refresh).
 *  - AC3: the "deriving" state is visible while Argon2id runs; a 401 shows one
 *    generic message with no server detail; a 429 and a protocol failure show
 *    fixed messages too.
 */

import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deriveClientKeys, unwrapVaultKey } from '@password-manager/crypto/client'
import { SessionProvider, useSession, type SessionContextValue } from './SessionProvider'
import { AUTH_MESSAGES } from './MasterPasswordForm'
import LoginPage from '../pages/LoginPage'
import UnlockPage from '../pages/UnlockPage'
import {
  FAKE_DERIVED_VAULT_KEY,
  FAKE_PRELOGIN_BODY,
  FAKE_UNWRAPPED_VAULT_KEY,
  jsonResponse,
  unlockOkBody,
} from './testPmV1'
import { resetArgon2ReadinessForTests } from '../crypto/argon2Readiness'
import { wasmCompileFailure } from '../crypto/testArgon2Failure'

vi.mock('@password-manager/crypto/client', async (importOriginal) =>
  (await import('./testPmV1')).mockCryptoClient(await importOriginal<object>()),
)

const MASTER_PW = 'form-test-master-password-001'
const EMAIL = 'form-user@example.test'

const captured: { session: SessionContextValue | null } = { session: null }

function Probe() {
  captured.session = useSession()
  return null
}

function VaultStub() {
  const { lock, signOut, extend } = useSession()
  return (
    <main>
      <h1>Vault</h1>
      <button type="button" onClick={() => void lock()}>
        Lock vault
      </button>
      <button type="button" onClick={() => void signOut()}>
        Sign out
      </button>
      <button type="button" onClick={() => void extend()}>
        Refresh session
      </button>
    </main>
  )
}

function renderAt(path: string) {
  const router = createMemoryRouter(
    [
      {
        element: (
          <SessionProvider>
            <Probe />
            <Outlet />
          </SessionProvider>
        ),
        children: [
          { path: '/login', element: <LoginPage /> },
          { path: '/unlock', element: <UnlockPage /> },
          { path: '/vault', element: <VaultStub /> },
        ],
      },
    ],
    { initialEntries: [path] },
  )
  render(<RouterProvider router={router} />)
  return router
}

interface Call {
  url: string
  body: string
}

/** Route-aware fetch: prelogin OK, unlock → `unlock`, lock/refresh OK. */
function apiStub(unlock: () => Response | Promise<Response>) {
  const calls: Call[] = []
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: typeof init?.body === 'string' ? init.body : '' })
    if (url === '/auth/prelogin') return jsonResponse(200, FAKE_PRELOGIN_BODY)
    if (url === '/auth/unlock') return unlock()
    if (url === '/auth/lock') return jsonResponse(200, { status: 'locked' })
    if (url === '/auth/refresh') {
      return jsonResponse(200, {
        accessToken: 'tok-2',
        refreshToken: 'ref-2',
        expiresIn: 900,
        tokenType: 'Bearer',
      })
    }
    return jsonResponse(404, {})
  })
  vi.stubGlobal('fetch', fetchMock)
  return calls
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const indexedDbOpen = vi.fn()

beforeEach(() => {
  captured.session = null
  localStorage.clear()
  sessionStorage.clear()
  vi.stubGlobal('indexedDB', { open: indexedDbOpen, deleteDatabase: vi.fn() })
  indexedDbOpen.mockClear()
})

afterEach(() => {
  vi.restoreAllMocks()
  resetArgon2ReadinessForTests()
})

async function submit(user: ReturnType<typeof userEvent.setup>, buttonName: string) {
  await user.type(screen.getByLabelText('Email'), EMAIL)
  await user.type(screen.getByLabelText('Master password'), MASTER_PW)
  await user.click(screen.getByRole('button', { name: buttonName }))
}

describe('pm-v1 unlock form — two steps, vault key in memory only (AC2)', () => {
  it('calls prelogin, then unlock, and puts the unwrapped vault key in the session', async () => {
    const user = userEvent.setup()
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const calls = apiStub(() => jsonResponse(200, unlockOkBody()))

    renderAt('/login')
    await submit(user, 'Sign in')
    await screen.findByRole('heading', { name: 'Vault', level: 1 })

    expect(calls.map((c) => c.url)).toEqual(['/auth/prelogin', '/auth/unlock'])
    expect(JSON.parse(calls[0].body)).toEqual({ identifier: EMAIL })
    expect(Object.keys(JSON.parse(calls[1].body)).sort()).toEqual(['authProof', 'identifier'])
    for (const call of calls) expect(call.body).not.toContain(MASTER_PW)

    // Derived from the prelogin salt + verifierSecret, unwrapped locally.
    expect(vi.mocked(deriveClientKeys)).toHaveBeenCalledTimes(1)
    const [password, salt, verifierSecret] = vi.mocked(deriveClientKeys).mock.calls[0]
    expect(password).toBe(MASTER_PW)
    expect(salt).toHaveLength(16)
    expect(verifierSecret).toHaveLength(32)
    expect(vi.mocked(unwrapVaultKey)).toHaveBeenCalledTimes(1)

    expect(captured.session?.vaultKey).toBe(FAKE_UNWRAPPED_VAULT_KEY)
    expect(captured.session?.accessToken).toBe('tok')

    // Nothing reached browser storage.
    expect(setItem).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
    expect(indexedDbOpen).not.toHaveBeenCalled()
  })

  it('clears the vault key on lock', async () => {
    const user = userEvent.setup()
    apiStub(() => jsonResponse(200, unlockOkBody()))

    renderAt('/login')
    await submit(user, 'Sign in')
    await screen.findByRole('heading', { name: 'Vault', level: 1 })
    expect(captured.session?.vaultKey).toBe(FAKE_UNWRAPPED_VAULT_KEY)

    await user.click(screen.getByRole('button', { name: 'Lock vault' }))
    await screen.findByRole('heading', { name: 'Unlock', level: 1 })
    await waitFor(() => expect(captured.session?.vaultKey).toBeNull())
    expect(captured.session?.accessToken).toBeNull()
  })

  it('clears the vault key on sign-out and lands on /login', async () => {
    const user = userEvent.setup()
    const calls = apiStub(() => jsonResponse(200, unlockOkBody()))

    const router = renderAt('/unlock')
    await submit(user, 'Unlock')
    await screen.findByRole('heading', { name: 'Vault', level: 1 })

    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    await screen.findByRole('heading', { name: 'Login', level: 1 })
    expect(router.state.location.pathname).toBe('/login')
    await waitFor(() => expect(captured.session?.vaultKey).toBeNull())
    expect(captured.session?.active).toBe(false)
    // Sign-out also revokes the server session (best effort).
    expect(calls.some((c) => c.url === '/auth/lock')).toBe(true)
  })

  it('keeps the vault key across a token refresh (rotation is not a lock)', async () => {
    const user = userEvent.setup()
    apiStub(() => jsonResponse(200, unlockOkBody()))

    renderAt('/login')
    await submit(user, 'Sign in')
    await screen.findByRole('heading', { name: 'Vault', level: 1 })

    await user.click(screen.getByRole('button', { name: 'Refresh session' }))
    await waitFor(() => expect(captured.session?.accessToken).toBe('tok-2'))
    expect(captured.session?.vaultKey).toBe(FAKE_UNWRAPPED_VAULT_KEY)
  })
})

describe('pm-v1 unlock form — UI states (AC3)', () => {
  it('shows the "deriving" state while Argon2id runs, then proceeds', async () => {
    const user = userEvent.setup()
    apiStub(() => jsonResponse(200, unlockOkBody()))
    const gate = deferred<void>()
    vi.mocked(deriveClientKeys).mockImplementationOnce(async () => {
      await gate.promise
      return { vaultKey: FAKE_DERIVED_VAULT_KEY, authProof: new Uint8Array(32).fill(9) }
    })

    renderAt('/login')
    await submit(user, 'Sign in')

    const status = await screen.findByRole('status')
    expect(status).toHaveTextContent(AUTH_MESSAGES.deriving)
    expect(screen.getByRole('button', { name: 'Deriving key...' })).toBeDisabled()
    expect(screen.getByLabelText('Master password')).toBeDisabled()
    expect(document.querySelector('form')).toHaveAttribute('aria-busy', 'true')

    await act(async () => {
      gate.resolve()
    })
    await screen.findByRole('heading', { name: 'Vault', level: 1 })
  })

  it('shows one generic message on 401, never the server detail, and clears the password', async () => {
    const user = userEvent.setup()
    apiStub(() =>
      jsonResponse(401, { error: 'Invalid credentials', message: 'user locked: 3 tries' }),
    )

    renderAt('/unlock')
    await submit(user, 'Unlock')

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(AUTH_MESSAGES.invalid)
    expect(document.body.textContent).not.toContain('Invalid credentials')
    expect(document.body.textContent).not.toContain('user locked')
    expect(screen.getByLabelText('Master password')).toHaveValue('')
    expect(captured.session?.vaultKey).toBeNull()
  })

  it('shows a fixed message on 429 from prelogin', async () => {
    const user = userEvent.setup()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(429, { error: 'Too Many Requests' })),
    )

    renderAt('/login')
    await submit(user, 'Sign in')

    expect(await screen.findByRole('alert')).toHaveTextContent(AUTH_MESSAGES.throttled)
  })

  it('treats a 200 whose vault key does not unwrap as a failure: no session', async () => {
    const user = userEvent.setup()
    apiStub(() => jsonResponse(200, unlockOkBody()))
    vi.mocked(unwrapVaultKey).mockRejectedValueOnce(new Error('pm-v1: vault key unwrap failed'))

    renderAt('/login')
    await submit(user, 'Sign in')

    expect(await screen.findByRole('alert')).toHaveTextContent(AUTH_MESSAGES.failed)
    expect(captured.session?.active).toBe(false)
    expect(captured.session?.vaultKey).toBeNull()
  })

  it.each([
    ['/login', 'Sign in'],
    ['/unlock', 'Unlock'],
  ])(
    '%s: an Argon2id WASM compile failure leaves the busy state with a generic error; /auth/unlock is never sent (t_3e3fbc0f)',
    async (path, button) => {
      const user = userEvent.setup()
      const calls = apiStub(() => jsonResponse(200, unlockOkBody()))
      vi.mocked(deriveClientKeys).mockImplementationOnce(() => wasmCompileFailure())

      renderAt(path)
      await submit(user, button)

      expect(await screen.findByRole('alert')).toHaveTextContent(AUTH_MESSAGES.cryptoUnavailable)
      expect(screen.queryByText(AUTH_MESSAGES.deriving)).toBeNull()
      expect(screen.getByLabelText('Email')).toBeEnabled()
      expect(screen.getByLabelText('Master password')).toBeEnabled()
      expect(screen.getByLabelText('Master password')).toHaveValue('')
      expect(document.querySelector('form')).toHaveAttribute('aria-busy', 'false')
      expect(document.body.textContent).not.toMatch(/wasm|CompileError|argon2/i)
      expect(calls.map((c) => c.url)).toEqual(['/auth/prelogin'])
      expect(captured.session?.vaultKey).toBeNull()

      // A retry fails at once (the module cannot start before a reload) and
      // sends nothing at all.
      await user.type(screen.getByLabelText('Master password'), MASTER_PW)
      await user.click(screen.getByRole('button', { name: button }))
      expect(await screen.findByRole('alert')).toHaveTextContent(AUTH_MESSAGES.cryptoUnavailable)
      expect(calls.map((c) => c.url)).toEqual(['/auth/prelogin'])
    },
  )
})
