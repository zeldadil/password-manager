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

  // SEC-001 Vector 6: with no recovery kit in V1 (ADR-008 C §4), the warning at
  // registration is the only control against losing the vault. These tests pin
  // the wording, not just the constant, so removing or watering down the text fails.
  describe('lost master password warning (SEC-001 V6, t_3d558494)', () => {
    const CANNOT_RESET = /cannot be reset or recovered/i
    const UNREADABLE = /vault (becomes|is) permanently unreadable/i
    const NO_RECOVERY = /no account recovery/i

    it('warns before any input that the master password cannot be reset, and losing it loses the vault', () => {
      renderRegister()
      // Shown up front: nothing typed, the submit button still disabled.
      expect(screen.getByRole('button', { name: 'Create account' })).toBeDisabled()
      const warning = screen.getByText(CANNOT_RESET).closest('#register-password-warning')
      expect(warning).not.toBeNull()
      expect(warning).toBeVisible()
      expect(warning).toHaveTextContent(CANNOT_RESET)
      expect(warning).toHaveTextContent(UNREADABLE)
      expect(warning).toHaveTextContent(NO_RECOVERY)
      expect(warning?.textContent).toBe(REGISTER_MESSAGES.lossWarning)
      // It sits before the submit button in the form, so it is read first.
      const submit = screen.getByRole('button', { name: 'Create account' })
      expect(
        warning!.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy()
    })

    it('is the accessible description of the master password field', () => {
      renderRegister()
      const field = screen.getByLabelText('Master password')
      expect(field.getAttribute('aria-describedby')?.split(/\s+/)).toContain(
        'register-password-warning',
      )
      expect(field).toHaveAccessibleDescription(CANNOT_RESET)
      expect(field).toHaveAccessibleDescription(UNREADABLE)
      expect(field).toHaveAccessibleDescription(NO_RECOVERY)
    })

    it('keeps the warning in the description alongside a password error', async () => {
      const user = userEvent.setup()
      stubRegister(() => jsonResponse(201, {}))
      renderRegister()

      await fill(user, 'something-else-entirely')
      await user.click(screen.getByRole('button', { name: 'Create account' }))

      const field = screen.getByLabelText('Master password')
      expect(field.getAttribute('aria-describedby')?.split(/\s+/)).toEqual([
        'register-error',
        'register-password-warning',
      ])
      expect(field).toHaveAccessibleDescription(
        `${REGISTER_MESSAGES.mismatch} ${REGISTER_MESSAGES.lossWarning}`,
      )
    })

    it('keeps the warning after an identity error (the error is then on the email field)', async () => {
      const user = userEvent.setup()
      stubRegister(() => jsonResponse(409, { error: 'Conflict' }))
      renderRegister()

      await fill(user)
      await user.click(screen.getByRole('button', { name: 'Create account' }))

      expect(await screen.findByRole('alert')).toHaveTextContent(REGISTER_MESSAGES.conflict)
      expect(screen.getByLabelText('Master password')).toHaveAttribute(
        'aria-describedby',
        'register-password-warning',
      )
      expect(screen.getByText(CANNOT_RESET)).toBeVisible()
    })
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
