/**
 * Change-password page: client-side bound on local wrong-current-password
 * failures, and the unknown outcome (ADR-008 C §10, decision t_09a57d85,
 * card t_5ab15091; QA conditions on PR #190).
 *
 * Test type: unit/integration — the real router (buildRoutes), SessionProvider,
 * RequireAuth, ChangePasswordPage, unlock screen and pmV1 client, with the
 * expensive crypto faked (testPmV1.ts) and fetch stubbed. The real crypto runs
 * in src/auth/changePassword.test.ts and in
 * tests/integration/web/pm-v1-change-password-bound.integration.test.tsx.
 *
 * A "local failure" is driven by making the (mocked) rewrapVaultKey reject,
 * which is exactly what a wrong current password does with the real crypto
 * (AES-GCM tag). Nothing is sent to /auth/change-password in that case.
 *
 * Covers:
 *  - AC1: 3 consecutive local failures → session locked through useLock
 *    (POST /auth/lock with the bearer token, session cleared, /unlock with a
 *    notice), and no change request at all; the count is SESSION-scoped
 *    (leaving and re-opening the page keeps it — QA condition 1); it resets on
 *    a new unlock (also one without a lock in between, which only login()'s
 *    own reset covers — t_03d306c5) and after a success, not on a token
 *    refresh; server 401s are
 *    not counted locally (the server already counts them).
 *  - AC2: reply lost after the request was sent, malformed 2xx, and any
 *    non-definitive status (5xx, other 4xx — QA condition 2) → the unknown-
 *    outcome message and a lock, never "could not be changed"; definitive
 *    refusals (400/401/423/429) stay on the page and do not lock.
 *
 * AR-4: synthetic data only (example.test identities, generated passwords).
 */

import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rewrapVaultKey } from '@password-manager/crypto/client'
import { KDF_PARAMS } from '@password-manager/crypto/kdf-params'
import { buildRoutes } from '../routes'
import { useSession, type SessionContextValue, type SessionState } from '../auth/SessionProvider'
import { authenticatedTestSession } from '../auth/testSession'
import { AUTH_MESSAGES } from '../auth/MasterPasswordForm'
import { FAKE_PRELOGIN_BODY, FAKE_UNWRAPPED_VAULT_KEY, unlockOkBody } from '../auth/testPmV1'
import { createQueryClient } from '../queryClient'
import { formatViolations, runAxe } from '../a11y/axe'
import { CHANGE_PASSWORD_MESSAGES, MAX_LOCAL_CURRENT_PASSWORD_FAILURES } from './ChangePasswordPage'

vi.mock('@password-manager/crypto/client', async (importOriginal) =>
  (await import('../auth/testPmV1')).mockCryptoClient(await importOriginal<object>()),
)

const OLD_PW = 'bound-page-old-master-password-01'
const NEW_PW = 'bound-page-new-master-password-02'
const WRONG_PW = 'bound-page-wrong-password-03'
const EMAIL = 'test-user@example.test'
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

function renderApp(initialSession: SessionState = sessionWithKey(), path = PATH) {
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
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

type Responder = () => Response | Promise<Response>

const plain = (status: number, body: unknown) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response

const okReply: Responder = () =>
  plain(200, {
    id: 'u-1',
    email: EMAIL,
    username: 'testuser',
    kdfParams: { ...KDF_PARAMS },
  })

/** fetch stub: prelogin, change-password (`change`), unlock (`unlock`), lock; data screens get []. */
function stubFetch(change: Responder, unlock: Responder = () => plain(200, unlockOkBody())) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      if (url === '/auth/prelogin') return plain(200, { ...FAKE_PRELOGIN_BODY })
      if (url === '/auth/change-password') return change()
      if (url === '/auth/unlock') return unlock()
      if (url === '/auth/lock') return { ok: true, status: 204, json: async () => ({}) }
      return plain(200, { data: [] })
    }),
  )
  return calls
}

const urls = (calls: Call[]) => calls.filter((c) => c.url.startsWith('/auth/')).map((c) => c.url)
const changeRequests = (calls: Call[]) => calls.filter((c) => c.url === '/auth/change-password')

type User = ReturnType<typeof userEvent.setup>

/**
 * Puts `value` into the field labelled `label` with one paste instead of one
 * keystroke per character (t_1f3c6a62). Every submit fills three 28–33-character
 * passwords and the longest AC1 tests submit five times plus an unlock: about
 * 530 keystrokes, each with its own events, React update and, by default, a
 * real-timer wait. That typing was most of the run time and stretched with
 * the host's load, past the 5 s test timeout (load 12–16, full suite). What
 * these tests check is the failure count, the lock and the requests sent, not
 * typing; the values entered are the same. Longest four tests, whole file,
 * idle host: 1.2 / 1.0 / 1.8 / 1.8 s typed → 0.45 / 0.30 / 0.47 / 0.43 s pasted.
 */
async function fill(user: User, label: string, value: string) {
  await user.click(screen.getByLabelText(label))
  await user.paste(value)
}

async function submit(user: User, current: string) {
  await fill(user, 'Current master password', current)
  await fill(user, 'New master password', NEW_PW)
  await fill(user, 'Confirm new master password', NEW_PW)
  await user.click(screen.getByRole('button', { name: 'Change master password' }))
}

/** One wrong current password, caught locally (re-wrap tag failure). */
async function localFailure(user: User) {
  vi.mocked(rewrapVaultKey).mockRejectedValueOnce(new Error('pm-v1: vault key rewrap failed'))
  await submit(user, WRONG_PW)
}

/** A local failure that must NOT lock: the generic message, still on the page. */
async function localFailureStays(user: User, router: ReturnType<typeof renderApp>) {
  await localFailure(user)
  expect(await screen.findByRole('alert')).toHaveTextContent(CHANGE_PASSWORD_MESSAGES.invalid)
  expect(router.state.location.pathname).toBe(PATH)
  expect(probe.session?.active).toBe(true)
}

async function expectLockedOnUnlock(
  router: ReturnType<typeof renderApp>,
  calls: Call[],
  notice: string,
) {
  expect(await screen.findByRole('heading', { name: 'Unlock', level: 1 })).toBeTruthy()
  expect(router.state.location.pathname).toBe('/unlock')
  expect(screen.getByText(notice)).toHaveAttribute('role', 'status')
  // Locked through useLock: POST /auth/lock with the session's bearer token.
  const lock = calls.filter((c) => c.url === '/auth/lock')
  expect(lock).toHaveLength(1)
  expect(lock[0].init?.method).toBe('POST')
  expect(JSON.stringify(lock[0].init?.headers)).toContain('Bearer access-1')
  // Session gone: tokens, vault key, account context.
  await waitFor(() => expect(probe.session?.active).toBe(false))
  expect(probe.session?.accessToken).toBeNull()
  expect(probe.session?.refreshToken).toBeNull()
  expect(probe.session?.vaultKey).toBeNull()
  expect(probe.session?.account).toBeNull()
}

/** Unlock again through the real unlock form (mocked crypto), back on the change page. */
async function unlockAgain(user: User, router: ReturnType<typeof renderApp>) {
  await fill(user, 'Email', EMAIL)
  await fill(user, 'Master password', OLD_PW)
  await user.click(screen.getByRole('button', { name: 'Unlock' }))
  await screen.findByRole('heading', { name: 'Vault', level: 1 })
  await router.navigate(PATH)
  await screen.findByRole('heading', { name: 'Change master password', level: 1 })
}

let setItem: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  probe.session = null
  localStorage.clear()
  sessionStorage.clear()
  setItem = vi.spyOn(Storage.prototype, 'setItem')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('C §10 — bound on local wrong-current-password failures (AC1)', () => {
  it('the bound is 3', () => {
    expect(MAX_LOCAL_CURRENT_PASSWORD_FAILURES).toBe(3)
  })

  it('3 consecutive local failures lock the session (useLock) and send NO change request', async () => {
    const user = userEvent.setup()
    const calls = stubFetch(okReply)
    const router = renderApp()

    await localFailureStays(user, router)
    await localFailureStays(user, router)
    expect(calls.some((c) => c.url === '/auth/lock')).toBe(false)

    await localFailure(user)
    await expectLockedOnUnlock(router, calls, AUTH_MESSAGES.changePasswordAttempts)

    expect(changeRequests(calls)).toEqual([])
    expect(urls(calls)).toEqual([
      '/auth/prelogin',
      '/auth/prelogin',
      '/auth/prelogin',
      '/auth/lock',
    ])
    for (const c of calls) {
      const raw = `${c.url}\n${String(c.init?.body ?? '')}\n${JSON.stringify(c.init?.headers ?? {})}`
      expect(raw).not.toContain(WRONG_PW)
      expect(raw).not.toContain(NEW_PW)
    }
    // Memory only: nothing written to browser storage.
    expect(setItem).not.toHaveBeenCalled()
  })

  it('the count is session-scoped: 2 failures, leave the page, come back, 1 failure → locked, no change request', async () => {
    const user = userEvent.setup()
    const calls = stubFetch(okReply)
    const router = renderApp()

    await localFailureStays(user, router)
    await localFailureStays(user, router)

    // Leave (the page unmounts) and come back through the Settings link.
    await router.navigate('/settings')
    await user.click(await screen.findByRole('link', { name: 'Change master password' }))
    await screen.findByRole('heading', { name: 'Change master password', level: 1 })
    expect(screen.queryByRole('alert')).toBeNull()

    await localFailure(user)
    await expectLockedOnUnlock(router, calls, AUTH_MESSAGES.changePasswordAttempts)
    expect(changeRequests(calls)).toEqual([])
  })

  it('a new unlock resets the count: 3 failures → lock → unlock → 2 more failures do not lock', async () => {
    const user = userEvent.setup()
    const calls = stubFetch(okReply)
    const router = renderApp()

    for (let i = 0; i < 2; i++) await localFailureStays(user, router)
    await localFailure(user)
    await expectLockedOnUnlock(router, calls, AUTH_MESSAGES.changePasswordAttempts)

    // The unlock is the server-counted step (POST /auth/unlock).
    await unlockAgain(user, router)
    expect(calls.filter((c) => c.url === '/auth/unlock')).toHaveLength(1)

    await localFailureStays(user, router)
    await localFailureStays(user, router)
    expect(calls.filter((c) => c.url === '/auth/lock')).toHaveLength(1)
    expect(changeRequests(calls)).toEqual([])
  })

  it('a new unlock with a vault key resets the count WITHOUT a lock in between: 2 failures → login(…, vaultKey) → 2 more failures do not lock, the 3rd does', async () => {
    // The test above goes through a lock, and the lock's clear() already
    // zeroes the count before the unlock, so it never reaches the reset in
    // login(). Here the session stays open: only login()'s own reset can
    // restart the count (t_03d306c5).
    const user = userEvent.setup()
    const calls = stubFetch(okReply)
    const router = renderApp()

    await localFailureStays(user, router)
    await localFailureStays(user, router)
    // A new unlock hands over a vault key (unlock flow), unlike a token refresh.
    act(() => probe.session!.login('access-2', 'refresh-2', 900, FAKE_UNWRAPPED_VAULT_KEY))
    await waitFor(() => expect(probe.session?.accessToken).toBe('access-2'))
    expect(probe.session?.active).toBe(true)

    // Without the reset, the first of these (2 + 1 = 3) would lock.
    await localFailureStays(user, router)
    await localFailureStays(user, router)
    expect(calls.some((c) => c.url === '/auth/lock')).toBe(false)

    // The count restarted at 0, it was not merely lowered: the 3rd failure locks.
    await localFailure(user)
    expect(await screen.findByRole('heading', { name: 'Unlock', level: 1 })).toBeTruthy()
    const lock = calls.filter((c) => c.url === '/auth/lock')
    expect(lock).toHaveLength(1)
    expect(JSON.stringify(lock[0].init?.headers)).toContain('Bearer access-2')
    expect(router.state.location.pathname).toBe('/unlock')
    expect(changeRequests(calls)).toEqual([])
    expect(setItem).not.toHaveBeenCalled()
  })

  it('2 failures then a success reset the count: after unlocking again, 2 failures still do not lock', async () => {
    const user = userEvent.setup()
    const calls = stubFetch(okReply)
    const router = renderApp()

    await localFailureStays(user, router)
    await localFailureStays(user, router)

    await submit(user, OLD_PW)
    expect(await screen.findByText(AUTH_MESSAGES.passwordChanged)).toHaveAttribute('role', 'status')
    expect(changeRequests(calls)).toHaveLength(1)

    await unlockAgain(user, router)
    // Without the reset, the first of these (2 + 1 = 3) would lock.
    await localFailureStays(user, router)
    await localFailureStays(user, router)
    expect(calls.some((c) => c.url === '/auth/lock')).toBe(false)
  })

  it('a token refresh does NOT reset the count (only a new unlock does)', async () => {
    const user = userEvent.setup()
    const calls = stubFetch(okReply)
    const router = renderApp()

    await localFailureStays(user, router)
    await localFailureStays(user, router)
    // extend() rotates tokens through login() without a vault key.
    act(() => probe.session!.login('access-2', 'refresh-2', 900))
    await waitFor(() => expect(probe.session?.accessToken).toBe('access-2'))

    await localFailure(user)
    expect(await screen.findByRole('heading', { name: 'Unlock', level: 1 })).toBeTruthy()
    const lock = calls.filter((c) => c.url === '/auth/lock')
    expect(lock).toHaveLength(1)
    expect(JSON.stringify(lock[0].init?.headers)).toContain('Bearer access-2')
    expect(router.state.location.pathname).toBe('/unlock')
  })

  it('server 401s are not counted locally (the server counts them): 3 in a row do not lock', async () => {
    const user = userEvent.setup()
    const calls = stubFetch(() => plain(401, { error: 'Invalid credentials' }))
    const router = renderApp()

    for (let i = 0; i < 3; i++) {
      await submit(user, OLD_PW)
      expect(await screen.findByRole('alert')).toHaveTextContent(CHANGE_PASSWORD_MESSAGES.invalid)
    }
    expect(router.state.location.pathname).toBe(PATH)
    expect(changeRequests(calls)).toHaveLength(3)
    expect(calls.some((c) => c.url === '/auth/lock')).toBe(false)
    expect(probe.session?.active).toBe(true)
  })

  it('the lock notice on the unlock screen has no axe violations', async () => {
    const user = userEvent.setup()
    const calls = stubFetch(okReply)
    const router = renderApp()
    for (let i = 0; i < 2; i++) await localFailureStays(user, router)
    await localFailure(user)
    await expectLockedOnUnlock(router, calls, AUTH_MESSAGES.changePasswordAttempts)
    const results = await runAxe()
    expect(formatViolations(results)).toBe('')
    expect(results.violations).toEqual([])
  })
})

describe('C §10 — unknown outcome after the change request was sent (AC2)', () => {
  const unknownCases: Array<[string, Responder]> = [
    ['reply lost (fetch rejected after send)', () => Promise.reject(new TypeError('network down'))],
    ['malformed 2xx (missing fields)', () => plain(200, { id: 1 })],
    [
      'malformed 2xx (not JSON)',
      () =>
        ({
          ok: true,
          status: 200,
          json: async () => {
            throw new SyntaxError('Unexpected token')
          },
        }) as unknown as Response,
    ],
    ['504 from a proxy', () => plain(504, {})],
    ['502 from a proxy', () => plain(502, {})],
    ['503', () => plain(503, {})],
    ['500', () => plain(500, {})],
    ['404 (not a definitive refusal)', () => plain(404, {})],
  ]

  for (const [label, responder] of unknownCases) {
    it(`${label} → the unknown-outcome message and a lock, never "could not be changed"`, async () => {
      const user = userEvent.setup()
      const calls = stubFetch(responder)
      const router = renderApp()

      await submit(user, OLD_PW)
      await expectLockedOnUnlock(router, calls, AUTH_MESSAGES.changePasswordUnknown)

      expect(changeRequests(calls)).toHaveLength(1)
      expect(document.body.textContent).not.toContain(CHANGE_PASSWORD_MESSAGES.failed)
      expect(document.body.textContent).not.toContain(CHANGE_PASSWORD_MESSAGES.network)
      expect(document.body.textContent).not.toContain('could not be changed')
      expect(document.body.textContent).not.toContain(AUTH_MESSAGES.passwordChanged)
    })
  }

  it('the exact guidance text (card t_5ab15091, in the UI language)', () => {
    expect(AUTH_MESSAGES.changePasswordUnknown).toBe(
      'Unknown outcome: unlock with your new master password; if it is refused, use the old one.',
    )
  })

  it('the guidance stays on the unlock screen after a refused unlock ("use the old one")', async () => {
    const user = userEvent.setup()
    const calls = stubFetch(
      () => Promise.reject(new TypeError('network down')),
      () => plain(401, { error: 'Invalid credentials' }),
    )
    const router = renderApp()

    await submit(user, OLD_PW)
    await expectLockedOnUnlock(router, calls, AUTH_MESSAGES.changePasswordUnknown)

    await fill(user, 'Email', EMAIL)
    await fill(user, 'Master password', NEW_PW)
    await user.click(screen.getByRole('button', { name: 'Unlock' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(AUTH_MESSAGES.invalid)
    expect(screen.getByText(AUTH_MESSAGES.changePasswordUnknown)).toBeTruthy()
    const results = await runAxe()
    expect(formatViolations(results)).toBe('')
  })

  const definitive: Array<[number, string]> = [
    [400, CHANGE_PASSWORD_MESSAGES.failed],
    [401, CHANGE_PASSWORD_MESSAGES.invalid],
    [423, CHANGE_PASSWORD_MESSAGES.failed],
    [429, CHANGE_PASSWORD_MESSAGES.throttled],
  ]
  for (const [status, message] of definitive) {
    it(`a definitive ${status} stays on the page with its fixed message and does not lock`, async () => {
      const user = userEvent.setup()
      const calls = stubFetch(() => plain(status, { error: 'server text never shown' }))
      const router = renderApp()

      await submit(user, OLD_PW)
      expect(await screen.findByRole('alert')).toHaveTextContent(message)
      expect(document.body.textContent).not.toContain('server text never shown')
      expect(router.state.location.pathname).toBe(PATH)
      expect(calls.some((c) => c.url === '/auth/lock')).toBe(false)
      expect(probe.session?.active).toBe(true)
    })
  }

  it('a network error BEFORE the change request (prelogin) is a plain, retryable network error', async () => {
    const user = userEvent.setup()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/auth/prelogin') throw new TypeError('offline')
        return plain(200, { data: [] })
      }),
    )
    const router = renderApp()
    await submit(user, OLD_PW)
    expect(await screen.findByRole('alert')).toHaveTextContent(CHANGE_PASSWORD_MESSAGES.network)
    expect(router.state.location.pathname).toBe(PATH)
    expect(probe.session?.active).toBe(true)
  })
})
