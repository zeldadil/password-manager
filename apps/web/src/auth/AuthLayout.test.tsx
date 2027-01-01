/// <reference types="node" />
/**
 * FE redesign 3/4 (t_c712af2c) — the pre-auth screens on the primitives.
 *
 * /login, /register and /unlock render in AuthLayout: a centred card with the
 * brand mark, the heading and its subtitle, fields stacked on the 2/4
 * primitives, framed status and error messages, a full-width primary submit
 * and the secure note. Behaviour (pm-v1 flow, focus, ids, error linkage) is
 * pinned by the existing page tests, which this card does not change; this
 * file pins the presentation contract and auth.css.
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deriveClientKeys } from '@password-manager/crypto/client'
import { buildRoutes } from '../routes'
import { AUTH_MESSAGES } from './MasterPasswordForm'
import { REGISTER_MESSAGES } from '../pages/RegisterPage'
import { FAKE_DERIVED_VAULT_KEY, withPrelogin } from './testPmV1'
import { resetArgon2ReadinessForTests } from '../crypto/argon2Readiness'

vi.mock('@password-manager/crypto/client', async (importOriginal) =>
  (await import('./testPmV1')).mockCryptoClient(await importOriginal<object>()),
)

const SECURE_NOTE = 'Your master password never leaves this device: your keys are derived locally.'

function renderAt(path: string) {
  const router = createMemoryRouter(buildRoutes(), { initialEntries: [path] })
  render(<RouterProvider router={router} />)
  return router
}

/** Hold the mocked derivation so the "deriving" phase stays on screen. */
function holdDerivation(): () => void {
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  vi.mocked(deriveClientKeys).mockImplementationOnce(async () => {
    await held
    return { vaultKey: FAKE_DERIVED_VAULT_KEY, authProof: new Uint8Array(32).fill(9) }
  })
  return release
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetArgon2ReadinessForTests()
})

const SCREENS = [
  {
    path: '/login',
    heading: 'Login',
    submit: 'Sign in',
    fields: 2,
    footerLink: 'Create an account',
  },
  {
    path: '/register',
    heading: 'Create account',
    submit: 'Create account',
    fields: 4,
    footerLink: 'Sign in',
  },
  { path: '/unlock', heading: 'Unlock', submit: 'Unlock', fields: 2, footerLink: null },
] as const

describe('pre-auth screens follow the redesign layout (t_c712af2c)', () => {
  it.each(SCREENS)('$path: centred card, brand, stacked fields, primary submit', (s) => {
    renderAt(s.path)
    const main = screen.getByRole('main')
    expect(main).toHaveClass('auth-page')

    // One card holds everything the screen shows.
    const card = main.querySelector(':scope > .auth-card')
    expect(card).toHaveClass('card', 'card--overlay')

    // Brand: decorative mark beside the page heading.
    const heading = screen.getByRole('heading', { level: 1, name: s.heading })
    const brand = heading.closest('.auth-brand')
    expect(brand).not.toBeNull()
    expect(card).toContainElement(brand as HTMLElement)
    const mark = (brand as HTMLElement).querySelector('.auth-brand__mark')
    expect(mark).toHaveAttribute('aria-hidden', 'true')
    expect(brand?.querySelector('.auth-brand__subtitle')?.textContent).toBeTruthy()

    // Fields: label above an .input, each in a .field.
    const form = (card as HTMLElement).querySelector('form.auth-form') as HTMLElement
    expect(form).not.toBeNull()
    const fields = form.querySelectorAll(':scope > .field')
    expect(fields).toHaveLength(s.fields)
    for (const field of fields) {
      expect(field.firstElementChild?.tagName).toBe('LABEL')
      expect(field.firstElementChild).toHaveClass('field__label')
      expect(field.querySelector('input')).toHaveClass('input')
    }

    const submit = within(form).getByRole('button', { name: s.submit })
    expect(submit).toHaveClass('btn', 'btn--primary', 'auth-submit')
    expect(within(form).getByText(SECURE_NOTE).closest('.auth-note')).not.toBeNull()

    const foot = (card as HTMLElement).querySelector('.auth-foot')
    if (s.footerLink) {
      expect(within(foot as HTMLElement).getByRole('link', { name: s.footerLink })).toBeTruthy()
    } else {
      expect(foot).toBeNull()
    }
  })

  it('login: the network error is a danger block, linked to the password, with a .btn Retry', async () => {
    const user = userEvent.setup()
    vi.stubGlobal(
      'fetch',
      withPrelogin(vi.fn().mockRejectedValueOnce(new TypeError('Network error'))),
    )
    renderAt('/login')
    await user.type(screen.getByLabelText('Email'), 'user@example.test')
    await user.type(screen.getByLabelText('Master password'), 'layout-test-password')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(AUTH_MESSAGES.network)
    expect(alert).toHaveClass('field__error', 'auth-message__error')
    const block = alert.parentElement as HTMLElement
    expect(block).toHaveClass('auth-message', 'auth-message--danger')
    expect(within(block).getByRole('button', { name: 'Retry' })).toHaveClass('btn')
    expect(screen.getByLabelText('Master password')).toHaveAccessibleDescription(
      AUTH_MESSAGES.network,
    )
  })

  it('login: the key-derivation status is a framed info message', async () => {
    const user = userEvent.setup()
    const release = holdDerivation()
    vi.stubGlobal('fetch', withPrelogin(vi.fn(() => new Promise(() => {}))))
    renderAt('/login')
    await user.type(screen.getByLabelText('Email'), 'user@example.test')
    await user.type(screen.getByLabelText('Master password'), 'layout-test-password')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))

    const status = await screen.findByText(AUTH_MESSAGES.deriving)
    expect(status).toHaveAttribute('role', 'status')
    expect(status).toHaveClass('auth-message', 'auth-message--info')
    release()
  })

  it('login: the "account created" notice is a framed success message', () => {
    const router = createMemoryRouter(buildRoutes(), {
      initialEntries: [{ pathname: '/login', state: { registered: true } }],
    })
    render(<RouterProvider router={router} />)
    const notice = screen.getByText('Account created. Sign in to unlock your vault.')
    expect(notice).toHaveClass('auth-message', 'auth-message--success')
  })

  it('register: the mismatch error is a danger block linked to the password', async () => {
    const user = userEvent.setup()
    renderAt('/register')
    await user.type(screen.getByLabelText('Email'), 'new-user@example.test')
    await user.type(screen.getByLabelText('Username'), 'newuser')
    await user.type(screen.getByLabelText('Master password'), 'layout-test-password')
    await user.type(screen.getByLabelText('Confirm master password'), 'something-else')
    await user.click(screen.getByRole('checkbox', { name: REGISTER_MESSAGES.acknowledge }))
    await user.click(screen.getByRole('button', { name: 'Create account' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(REGISTER_MESSAGES.mismatch)
    expect(alert).toHaveClass('field__error')
    expect(alert.parentElement).toHaveClass('auth-message', 'auth-message--danger')
    // The error first, then the standing lost-password warning (SEC-001 V6, t_3d558494).
    expect(screen.getByLabelText('Master password')).toHaveAccessibleDescription(
      `${REGISTER_MESSAGES.mismatch} ${REGISTER_MESSAGES.lossWarning}`,
    )
  })
})

// ── auth.css ────────────────────────────────────────────────────────────────

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'auth.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
)

function decls(selector: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1].trim().replace(/\s+/g, ' ') !== selector) continue
    for (const d of m[2].split(';')) {
      const [prop, value] = d.split(/:(.*)/s).map((x) => x.trim())
      if (prop && value) out[prop] = value
    }
  }
  return out
}

describe('auth.css (t_c712af2c)', () => {
  it('centres the card on the page, at most 400px wide', () => {
    expect(decls('.auth-page')).toMatchObject({ display: 'grid', 'place-items': 'center' })
    expect(decls('.auth-page > .auth-card').width).toBe('min(400px, 100%)')
  })

  it('stacks the form with a spacing token', () => {
    expect(decls('.auth-form')).toMatchObject({
      display: 'flex',
      'flex-direction': 'column',
      gap: 'var(--space-4)',
    })
  })

  it('gives each message kind its own status token', () => {
    expect(decls('.auth-message--success')['border-left-color']).toBe('var(--success)')
    expect(decls('.auth-message--info')['border-left-color']).toBe('var(--accent)')
    expect(decls('.auth-message--warning')['border-left-color']).toBe('var(--warning)')
    expect(decls('.auth-message--danger')['border-left-color']).toBe('var(--danger)')
    expect(decls('.auth-message__error').color).toBe('var(--danger)')
  })

  it('declares no motion of its own (reduced motion: index.css)', () => {
    expect(css).not.toMatch(/\b(transition|animation|transform)\s*:/)
  })
})
