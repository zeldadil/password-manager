/**
 * Unit tests for RegisterPage (FE-OPB-1, t_2d3834a5; ADR-008 A §2).
 *
 * The Argon2id derivation and the key wrap are faked (testPmV1.ts) so the UI
 * states can be driven; the request body itself is built by the shipped pmV1
 * client. The real derivation runs in pmV1.test.ts and in
 * tests/integration/web/pm-v1-register-unlock.integration.test.tsx.
 */

import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deriveClientKeys, wrapVaultKey } from '@password-manager/crypto/client'
import { KDF_PARAMS } from '@password-manager/crypto/kdf-params'
import { buildRoutes } from '../routes'
import RegisterPage, { REGISTER_MESSAGES } from './RegisterPage'
import { FAKE_DERIVED_VAULT_KEY, jsonResponse } from '../auth/testPmV1'
import { resetArgon2ReadinessForTests } from '../crypto/argon2Readiness'
import { wasmCompileFailure } from '../crypto/testArgon2Failure'

vi.mock('@password-manager/crypto/client', async (importOriginal) =>
  (await import('../auth/testPmV1')).mockCryptoClient(await importOriginal<object>()),
)

const EMAIL = 'new-user@example.test'
const USERNAME = 'newuser'
const MASTER_PW = 'register-test-master-password-001'

function renderRegister() {
  const router = createMemoryRouter(buildRoutes(), { initialEntries: ['/register'] })
  render(<RouterProvider router={router} />)
  return router
}

async function fill(user: ReturnType<typeof userEvent.setup>, confirm = MASTER_PW) {
  await user.type(screen.getByLabelText('Email'), EMAIL)
  await user.type(screen.getByLabelText('Username'), USERNAME)
  await user.type(screen.getByLabelText('Master password'), MASTER_PW)
  await user.type(screen.getByLabelText('Confirm master password'), confirm)
}

interface Call {
  url: string
  init?: RequestInit
}

function stubRegister(response: () => Response | Promise<Response>) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      return response()
    }),
  )
  return calls
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
  resetArgon2ReadinessForTests()
})

describe('RegisterPage', () => {
  it('renders a labelled form and is routed at /register', () => {
    renderRegister()
    expect(screen.getByRole('heading', { name: 'Create account', level: 1 })).toBeTruthy()
    expect(screen.getByLabelText('Email')).toHaveAttribute('type', 'email')
    expect(screen.getByLabelText('Username')).toHaveAttribute('type', 'text')
    expect(screen.getByLabelText('Master password')).toHaveAttribute('type', 'password')
    expect(screen.getByLabelText('Confirm master password')).toHaveAttribute('type', 'password')
    expect(screen.getByRole('button', { name: 'Create account' })).toBeDisabled()
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login')
  })

  it('POSTs the ADR-008 A §2.1 body — never the master password — then sends the user to sign in', async () => {
    const user = userEvent.setup()
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const calls = stubRegister(() =>
      jsonResponse(201, { id: 'u-1', email: EMAIL, username: USERNAME, kdfParams: KDF_PARAMS }),
    )
    const router = renderRegister()

    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Create account' }))

    expect(await screen.findByRole('heading', { name: 'Login', level: 1 })).toBeTruthy()
    expect(router.state.location.pathname).toBe('/login')
    expect(screen.getByText(/Account created/)).toHaveAttribute('role', 'status')

    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('/auth/register')
    expect(calls[0].init?.method).toBe('POST')
    const raw = String(calls[0].init?.body)
    expect(raw).not.toContain(MASTER_PW)
    const body = JSON.parse(raw) as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual(
      [
        'authProof',
        'email',
        'kdfParams',
        'salt',
        'username',
        'vaultKeyEncrypted',
        'vaultKeyIv',
        'vaultKeyTag',
        'verifierSecret',
      ].sort(),
    )
    expect(body.email).toBe(EMAIL)
    expect(body.username).toBe(USERNAME)
    expect(body.kdfParams).toEqual(KDF_PARAMS)

    // Derivation ran on the typed password with a fresh 16-byte salt and 32-byte
    // verifierSecret; a 32-byte random vault key was wrapped under the result.
    const [password, salt, verifierSecret] = vi.mocked(deriveClientKeys).mock.calls[0]
    expect(password).toBe(MASTER_PW)
    expect(salt).toHaveLength(16)
    expect(verifierSecret).toHaveLength(32)
    const [wrapKey, plaintext] = vi.mocked(wrapVaultKey).mock.calls[0]
    expect(wrapKey).toBe(FAKE_DERIVED_VAULT_KEY)
    expect(plaintext).toHaveLength(32)
    // …and zeroed right after wrapping (architect decision 1).
    expect(Array.from(plaintext).every((b) => b === 0)).toBe(true)

    expect(setItem).not.toHaveBeenCalled()
  })

  it('refuses mismatched master passwords without calling the API', async () => {
    const user = userEvent.setup()
    const calls = stubRegister(() => jsonResponse(201, {}))
    renderRegister()

    await fill(user, 'something-else-entirely')
    await user.click(screen.getByRole('button', { name: 'Create account' }))

    expect(screen.getByRole('alert')).toHaveTextContent(REGISTER_MESSAGES.mismatch)
    expect(screen.getByLabelText('Confirm master password')).toHaveValue('')
    expect(calls).toHaveLength(0)
    expect(vi.mocked(deriveClientKeys)).not.toHaveBeenCalled()
  })

  it('shows the "deriving" state while Argon2id runs', async () => {
    const user = userEvent.setup()
    stubRegister(() =>
      jsonResponse(201, { id: 'u-1', email: EMAIL, username: USERNAME, kdfParams: KDF_PARAMS }),
    )
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    vi.mocked(deriveClientKeys).mockImplementationOnce(async () => {
      await gate
      return { vaultKey: FAKE_DERIVED_VAULT_KEY, authProof: new Uint8Array(32).fill(9) }
    })
    renderRegister()

    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Create account' }))

    expect(await screen.findByText(REGISTER_MESSAGES.deriving)).toHaveAttribute('role', 'status')
    expect(screen.getByRole('button', { name: 'Deriving key...' })).toBeDisabled()

    await act(async () => release())
    expect(await screen.findByRole('heading', { name: 'Login', level: 1 })).toBeTruthy()
  })

  it.each([
    [409, REGISTER_MESSAGES.conflict],
    [400, REGISTER_MESSAGES.invalid],
    [500, REGISTER_MESSAGES.failed],
  ])(
    'shows a fixed message on %i (never the server text) and clears both passwords',
    async (status, message) => {
      const user = userEvent.setup()
      stubRegister(() => jsonResponse(status, { error: 'Conflict', message: 'server-side detail' }))
      render(
        <RouterProvider router={createMemoryRouter([{ path: '/', element: <RegisterPage /> }])} />,
      )

      await fill(user)
      await user.click(screen.getByRole('button', { name: 'Create account' }))

      expect(await screen.findByRole('alert')).toHaveTextContent(message)
      expect(document.body.textContent).not.toContain('server-side detail')
      expect(screen.getByLabelText('Master password')).toHaveValue('')
      expect(screen.getByLabelText('Confirm master password')).toHaveValue('')
    },
  )

  it('says registration is closed on a 403, never invites a retry, and keeps the button disabled (t_b60f309d)', async () => {
    const user = userEvent.setup()
    const calls = stubRegister(() =>
      jsonResponse(403, { error: 'Forbidden', code: 'FORBIDDEN', message: 'server-side detail' }),
    )
    renderRegister()

    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Create account' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(REGISTER_MESSAGES.closed)
    expect(REGISTER_MESSAGES.closed).toBe(
      'Registration is closed on this instance. Ask the administrator.',
    )
    expect(alert.textContent).not.toMatch(/try again|retry/i)
    expect(document.body.textContent).not.toContain('server-side detail')
    expect(screen.getByLabelText('Master password')).toHaveValue('')
    expect(screen.getByLabelText('Confirm master password')).toHaveValue('')

    // Re-filling the form does not re-enable the submit: the instance is closed.
    await user.type(screen.getByLabelText('Master password'), MASTER_PW)
    await user.type(screen.getByLabelText('Confirm master password'), MASTER_PW)
    expect(screen.getByRole('button', { name: 'Create account' })).toBeDisabled()
    expect(calls).toHaveLength(1)
  })

  it('shows "Too many attempts — try again in N s." on a 429, N from Retry-After (t_b60f309d)', async () => {
    const user = userEvent.setup()
    stubRegister(
      () =>
        new Response(
          JSON.stringify({ error: 'Too Many Requests', message: 'server-side detail' }),
          {
            status: 429,
            headers: { 'Content-Type': 'application/json', 'Retry-After': '42' },
          },
        ),
    )
    renderRegister()

    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Create account' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts — try again in 42 s.',
    )
    expect(REGISTER_MESSAGES.throttledIn(42)).toBe('Too many attempts — try again in 42 s.')
    expect(document.body.textContent).not.toContain('server-side detail')
    expect(screen.getByLabelText('Master password')).toHaveValue('')
    // A throttle is temporary: once re-filled, the form can be submitted again.
    await user.type(screen.getByLabelText('Master password'), MASTER_PW)
    await user.type(screen.getByLabelText('Confirm master password'), MASTER_PW)
    expect(screen.getByRole('button', { name: 'Create account' })).toBeEnabled()
  })

  it('falls back to a generic throttle message on a 429 without Retry-After (t_b60f309d)', async () => {
    const user = userEvent.setup()
    stubRegister(() => jsonResponse(429, { error: 'Too Many Requests' }))
    renderRegister()

    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Create account' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(REGISTER_MESSAGES.throttled)
    expect(alert.textContent).not.toMatch(/\d/)
    expect(alert.textContent).not.toBe(REGISTER_MESSAGES.failed)
  })

  it('shows a network message when the request cannot be sent', async () => {
    const user = userEvent.setup()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    renderRegister()

    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Create account' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(REGISTER_MESSAGES.network)
  })

  it('leaves the busy state with a generic error when the Argon2id WASM cannot be compiled (t_3e3fbc0f)', async () => {
    const user = userEvent.setup()
    const calls = stubRegister(() =>
      jsonResponse(201, { id: 'u-1', email: EMAIL, username: USERNAME, kdfParams: KDF_PARAMS }),
    )
    vi.mocked(deriveClientKeys).mockImplementationOnce(() => wasmCompileFailure())
    renderRegister()

    await fill(user)
    await user.click(screen.getByRole('button', { name: 'Create account' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(REGISTER_MESSAGES.cryptoUnavailable)
    expect(screen.queryByText(REGISTER_MESSAGES.deriving)).toBeNull()
    // Every field and the button are usable again; nothing technical is shown.
    for (const label of ['Email', 'Username', 'Master password', 'Confirm master password']) {
      expect(screen.getByLabelText(label)).toBeEnabled()
    }
    expect(screen.getByLabelText('Email')).toHaveValue(EMAIL)
    expect(screen.getByLabelText('Master password')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Create account' })).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/wasm|CompileError|argon2/i)
    expect(calls).toHaveLength(0)
  })
})
