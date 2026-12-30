/**
 * Unit tests for ChangePasswordPage (FE-OPB-2, t_a2cc6e9c; ADR-008 B §1–§5, C §6).
 *
 * The Argon2id derivation and the AES-GCM re-wrap are faked (testPmV1.ts) so
 * the UI states can be driven quickly; the request body itself is built by the
 * shipped pmV1 client. The real crypto runs in src/auth/changePassword.test.ts
 * and in tests/integration/web/pm-v1-change-password.integration.test.tsx.
 *
 * Covers: labelled form + basic a11y (axe), happy path (one C §6 request, no
 * password on the wire, session ended locally without /auth/lock, user sent to
 * /unlock with a notice), wrong old password (local tag failure and server
 * 401 → one generic message, fields cleared, session kept), mismatch, missing
 * account context, deriving state.
 */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deriveClientKeys, rewrapVaultKey } from '@password-manager/crypto/client'
import { KDF_PARAMS } from '@password-manager/crypto/kdf-params'
import { buildRoutes } from '../routes'
import { useSession, type SessionContextValue, type SessionState } from '../auth/SessionProvider'
import { authenticatedTestSession } from '../auth/testSession'
import { AUTH_MESSAGES } from '../auth/MasterPasswordForm'
import {
  FAKE_DERIVED_VAULT_KEY,
  FAKE_PRELOGIN_BODY,
  FAKE_UNWRAPPED_VAULT_KEY,
} from '../auth/testPmV1'
import { createQueryClient } from '../queryClient'
import { formatViolations, runAxe } from '../a11y/axe'
import { CHANGE_PASSWORD_MESSAGES } from './ChangePasswordPage'
import { resetArgon2ReadinessForTests } from '../crypto/argon2Readiness'
import { wasmCompileFailure } from '../crypto/testArgon2Failure'

vi.mock('@password-manager/crypto/client', async (importOriginal) =>
  (await import('../auth/testPmV1')).mockCryptoClient(await importOriginal<object>()),
)

const OLD_PW = 'change-page-old-master-password-01'
const NEW_PW = 'change-page-new-master-password-02'
const PATH = '/settings/change-password'

interface Call {
  url: string
  init?: RequestInit
}

const probe: { session: SessionContextValue | null } = { session: null }
function Probe() {
  probe.session = useSession()
  return null
}

function sessionWithKey(): SessionState {
  return { ...authenticatedTestSession(), vaultKey: FAKE_UNWRAPPED_VAULT_KEY }
}

function renderPage(initialSession: SessionState = sessionWithKey()) {
  const routes = buildRoutes({ initialSession })
  const root = routes[0]
  root.children = root.children?.map((child) => ({
    ...child,
    element: (
      <>
        <Probe />
        {child.element}
      </>
    ),
  }))
  const router = createMemoryRouter(routes, { initialEntries: [PATH] })
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

/** fetch stub: prelogin + change-password answered by `change`; data screens get []. */
function stubFetch(change: () => Response | Promise<Response>) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      if (url === '/auth/prelogin') {
        return { ok: true, status: 200, json: async () => ({ ...FAKE_PRELOGIN_BODY }) }
      }
      if (url === '/auth/change-password') return change()
      return { ok: true, status: 200, json: async () => ({ data: [] }) }
    }),
  )
  return calls
}

function authCalls(calls: Call[]) {
  return calls.filter((c) => c.url.startsWith('/auth/'))
}

const okReply = () =>
  ({
    ok: true,
    status: 200,
    json: async () => ({
      id: 'u-1',
      email: 'test-user@example.test',
      username: 'testuser',
      kdfParams: { ...KDF_PARAMS },
    }),
  }) as unknown as Response

async function fill(user: ReturnType<typeof userEvent.setup>, confirm = NEW_PW) {
  await user.type(screen.getByLabelText('Current master password'), OLD_PW)
  await user.type(screen.getByLabelText('New master password'), NEW_PW)
  await user.type(screen.getByLabelText('Confirm new master password'), confirm)
}

beforeEach(() => {
  probe.session = null
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetArgon2ReadinessForTests()
})

describe('ChangePasswordPage — form and accessibility', () => {
  it('renders a labelled form at /settings/change-password inside the app shell', () => {
    stubFetch(okReply)
    renderPage()
    expect(screen.getByRole('heading', { name: 'Change master password', level: 1 })).toBeTruthy()
    for (const label of [
      'Current master password',
      'New master password',
      'Confirm new master password',
    ]) {
      const input = screen.getByLabelText(label)
      expect(input).toHaveAttribute('type', 'password')
      expect(input).toHaveAttribute(
        'autocomplete',
        label.startsWith('Current') ? 'current-password' : 'new-password',
      )
      expect(input).toBeRequired()
    }
    expect(screen.getByRole('button', { name: 'Change master password' })).toBeDisabled()
    // The consequence is stated before submitting.
    expect(screen.getByText(CHANGE_PASSWORD_MESSAGES.explainer)).toBeTruthy()
  })

  it('has no axe violations (idle and error states)', async () => {
    const user = userEvent.setup()
    stubFetch(okReply)
    renderPage()
    const idle = await runAxe()
    expect(formatViolations(idle)).toBe('')
    expect(idle.violations).toEqual([])
    expect(idle.incomplete).toEqual([])

    await fill(user, 'something-else')
    await user.click(screen.getByRole('button', { name: 'Change master password' }))
    await screen.findByRole('alert')
    const errored = await runAxe()
    expect(formatViolations(errored)).toBe('')
    expect(errored.violations).toEqual([])
  })

  it('links the error to the field it is about and moves focus there', async () => {
    const user = userEvent.setup()
    stubFetch(okReply)
    renderPage()
    await fill(user, 'something-else')
    await user.click(screen.getByRole('button', { name: 'Change master password' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(CHANGE_PASSWORD_MESSAGES.mismatch)
    const field = screen.getByLabelText('New master password')
    expect(field).toHaveAttribute('aria-describedby', alert.id)
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(document.activeElement).toBe(field)
  })
})

describe('ChangePasswordPage — happy path (AC1, AC2)', () => {
  it('sends ONE C §6 request (no password), ends the session without /auth/lock and goes to /unlock', async () => {
    const user = userEvent.setup()
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const calls = stubFetch(okReply)
    const router = renderPage()

    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Change master password' }))

    expect(await screen.findByRole('heading', { name: 'Unlock', level: 1 })).toBeTruthy()
    expect(router.state.location.pathname).toBe('/unlock')
    expect(screen.getByText(AUTH_MESSAGES.passwordChanged)).toHaveAttribute('role', 'status')

    // prelogin, then the single change request; no /auth/lock (tokens are
    // already revoked server-side, B §5).
    expect(authCalls(calls).map((c) => c.url)).toEqual(['/auth/prelogin', '/auth/change-password'])
    const change = authCalls(calls)[1]
    expect(change.init?.method).toBe('POST')
    // Unauthenticated, proof-based endpoint: no bearer token is attached.
    expect(JSON.stringify(change.init?.headers)).not.toContain('Bearer')
    const body = JSON.parse(String(change.init?.body)) as Record<string, string>
    expect(Object.keys(body).sort()).toEqual(
      [
        'identifier',
        'newAuthProof',
        'newVaultKeyEncrypted',
        'newVaultKeyIv',
        'newVaultKeyTag',
        'newVerifierSecret',
        'oldAuthProof',
      ].sort(),
    )
    expect(body.identifier).toBe('test-user@example.test')
    for (const c of calls) {
      const raw = `${c.url}\n${String(c.init?.body ?? '')}\n${JSON.stringify(c.init?.headers ?? {})}`
      expect(raw).not.toContain(OLD_PW)
      expect(raw).not.toContain(NEW_PW)
    }

    // Session gone: tokens, vault key and account context.
    await waitFor(() => expect(probe.session?.active).toBe(false))
    expect(probe.session?.accessToken).toBeNull()
    expect(probe.session?.refreshToken).toBeNull()
    expect(probe.session?.vaultKey).toBeNull()
    expect(probe.session?.account).toBeNull()
    expect(setItem).not.toHaveBeenCalled()
  })

  it('shows the deriving status and disables the form while Argon2id runs', async () => {
    const user = userEvent.setup()
    // Hold the (mocked) old-key derivation so the deriving phase stays on screen.
    let releaseDerive: () => void = () => {}
    const held = new Promise<void>((resolve) => (releaseDerive = resolve))
    const mockedDerive = vi.mocked(deriveClientKeys)
    mockedDerive.mockImplementationOnce(async () => {
      await held
      return { vaultKey: FAKE_DERIVED_VAULT_KEY, authProof: new Uint8Array(32).fill(9) }
    })
    const calls = stubFetch(okReply)
    renderPage()

    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Change master password' }))

    expect(await screen.findByText(CHANGE_PASSWORD_MESSAGES.deriving)).toHaveAttribute(
      'role',
      'status',
    )
    expect(screen.getByRole('button', { name: 'Deriving keys...' })).toBeDisabled()
    expect(screen.getByLabelText('Current master password')).toBeDisabled()
    expect(document.querySelector('form')).toHaveAttribute('aria-busy', 'true')
    expect(authCalls(calls).map((c) => c.url)).toEqual(['/auth/prelogin'])

    releaseDerive()
    expect(await screen.findByRole('heading', { name: 'Unlock', level: 1 })).toBeTruthy()
  })
})

describe('ChangePasswordPage — failures (AC3)', () => {
  it('a server 401 shows one generic message (no server text), clears the fields and keeps the session', async () => {
    const user = userEvent.setup()
    stubFetch(
      () =>
        ({
          ok: false,
          status: 401,
          json: async () => ({ error: 'Invalid credentials' }),
        }) as unknown as Response,
    )
    const router = renderPage()

    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Change master password' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(CHANGE_PASSWORD_MESSAGES.invalid)
    expect(document.body.textContent).not.toContain('Invalid credentials')
    expect(router.state.location.pathname).toBe(PATH)
    for (const label of [
      'Current master password',
      'New master password',
      'Confirm new master password',
    ]) {
      expect(screen.getByLabelText(label)).toHaveValue('')
    }
    expect(document.activeElement).toBe(screen.getByLabelText('Current master password'))
    expect(probe.session?.active).toBe(true)
    expect(probe.session?.vaultKey).toBe(FAKE_UNWRAPPED_VAULT_KEY)
  })

  it('a wrong old password caught locally (re-wrap tag failure) shows the same message and sends no change request', async () => {
    const user = userEvent.setup()
    vi.mocked(rewrapVaultKey).mockRejectedValueOnce(new Error('pm-v1: vault key rewrap failed'))
    const calls = stubFetch(okReply)
    renderPage()

    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Change master password' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(CHANGE_PASSWORD_MESSAGES.invalid)
    expect(authCalls(calls).map((c) => c.url)).toEqual(['/auth/prelogin'])
    expect(probe.session?.active).toBe(true)
  })

  it('maps 429 and network failures to fixed messages', async () => {
    const user = userEvent.setup()
    stubFetch(() => ({ ok: false, status: 429, json: async () => ({}) }) as unknown as Response)
    renderPage()
    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Change master password' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(CHANGE_PASSWORD_MESSAGES.throttled)
  })

  it('maps a rejected fetch BEFORE the change request (prelogin) to the network message', async () => {
    const user = userEvent.setup()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/auth/prelogin') throw new TypeError('offline')
        return { ok: true, status: 200, json: async () => ({ data: [] }) }
      }),
    )
    renderPage()
    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Change master password' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(CHANGE_PASSWORD_MESSAGES.network)
    // A rejected change request itself is an UNKNOWN outcome (C §10): see
    // ChangePasswordPage.bound.test.tsx.
  })

  it('a confirmation mismatch is refused before any request', async () => {
    const user = userEvent.setup()
    const calls = stubFetch(okReply)
    renderPage()
    await fill(user, 'not-the-same')
    await user.click(screen.getByRole('button', { name: 'Change master password' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(CHANGE_PASSWORD_MESSAGES.mismatch)
    expect(authCalls(calls)).toEqual([])
  })

  it('an Argon2id WASM compile failure shows a generic error, re-enables the form and sends no change request (t_3e3fbc0f)', async () => {
    const user = userEvent.setup()
    const calls = stubFetch(okReply)
    vi.mocked(deriveClientKeys).mockImplementationOnce(() => wasmCompileFailure())
    renderPage()

    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Change master password' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      CHANGE_PASSWORD_MESSAGES.cryptoUnavailable,
    )
    expect(screen.queryByText(CHANGE_PASSWORD_MESSAGES.deriving)).toBeNull()
    expect(screen.getByLabelText('Current master password')).toBeEnabled()
    expect(screen.getByLabelText('Current master password')).toHaveValue('')
    expect(document.body.textContent).not.toMatch(/wasm|CompileError|argon2/i)
    expect(authCalls(calls).map((c) => c.url)).toEqual(['/auth/prelogin'])
    // Not a wrong password: the session is kept and no attempt is counted.
    expect(probe.session?.active).toBe(true)
  })

  it('without an unlock context in the session, explains how to proceed and shows no form', () => {
    stubFetch(okReply)
    renderPage({ ...sessionWithKey(), account: null })
    expect(screen.getByText(CHANGE_PASSWORD_MESSAGES.noAccount)).toBeTruthy()
    expect(screen.queryByLabelText('Current master password')).toBeNull()
  })
})
