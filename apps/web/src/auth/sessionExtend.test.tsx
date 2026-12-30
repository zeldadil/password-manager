import { act, render, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionProvider, useSession, type SessionContextValue } from './SessionProvider'
import { useSessionRequest } from './useSessionRequest'
import { authenticatedTestSession } from './testSession'

/**
 * SessionProvider.extend() — single-flight + expire() without a refresh token
 * (t_5d6dda41, follow-up of t_347b66a1 / qa condition #1231).
 *
 * The API rotates refresh tokens and revokes the old one
 * (apps/services/api/src/auth/refresh.ts): a second POST /auth/refresh that
 * presents an already-rotated token is refused, which ends the session. The
 * fetch stub below models exactly that, so a duplicate refresh is observable
 * as a landing on /login.
 *
 * Test data is synthetic: opaque placeholder tokens, fetch stubbed, no request
 * leaves the test.
 */

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const okEnvelope = {
  header: { status: 'success', code: 200, message: 'OK' },
  body: { data: [] },
}

const unauthorizedEnvelope = {
  header: { status: 'error', code: 401, message: 'Unauthorized' },
  body: { error: { code: 'UNAUTHORIZED', message: 'Session rejected' } },
}

interface DataCall {
  url: string
  authorization: string | null
}

/**
 * Rotating-refresh API stub. `refresh-N` is accepted once and rotated to
 * `refresh-(N+1)` / `access-(N+1)`; any other refresh token is refused.
 * Data reads succeed only with the current access token issued by a refresh.
 */
function stubRotatingApi(options: { delayDataMs?: (url: string) => number } = {}) {
  const refreshBodies: string[] = []
  const dataCalls: DataCall[] = []
  let generation = 1
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/auth/refresh')) {
        const body = String(init?.body)
        refreshBodies.push(body)
        // Let concurrent callers pile up while the refresh is in flight.
        await new Promise((r) => setTimeout(r, 10))
        const presented = (JSON.parse(body) as { refreshToken?: string }).refreshToken
        if (presented === `refresh-${generation}`) {
          generation += 1
          return json(200, {
            accessToken: `access-${generation}`,
            refreshToken: `refresh-${generation}`,
            expiresIn: 900,
            tokenType: 'Bearer',
          })
        }
        return json(401, { message: 'Refresh token has been revoked or expired.' })
      }
      const authorization = new Headers(init?.headers).get('Authorization')
      dataCalls.push({ url, authorization })
      const delay = options.delayDataMs?.(url) ?? 0
      if (delay > 0) await new Promise((r) => setTimeout(r, delay))
      // The session's starting token (`access-1`) has expired: only a token
      // issued by a refresh is accepted.
      if (generation > 1 && authorization === `Bearer access-${generation}`) {
        return json(200, okEnvelope)
      }
      return json(401, unauthorizedEnvelope)
    }),
  )
  return { refreshBodies, dataCalls }
}

type Settled = PromiseSettledResult<unknown>[]

/** Renders a screen that fires two session requests at the same time on mount. */
function renderConcurrentRequests() {
  const outcome: { settled: Settled | null } = { settled: null }
  function TwoRequests() {
    const sessionRequest = useSessionRequest()
    useEffect(() => {
      void Promise.allSettled([
        sessionRequest((c) => c.get('/resources')),
        sessionRequest((c) => c.get('/tags')),
      ]).then((settled) => {
        outcome.settled = settled
      })
    }, []) // eslint-disable-line react-hooks/exhaustive-deps -- fire once on mount
    return <h1>Screen</h1>
  }
  const router = createMemoryRouter(
    [
      {
        path: '/screen',
        element: (
          <SessionProvider initialSession={authenticatedTestSession()}>
            <TwoRequests />
          </SessionProvider>
        ),
      },
      { path: '/login', element: <h1>Login</h1> },
    ],
    { initialEntries: ['/screen'] },
  )
  render(<RouterProvider router={router} />)
  return { router, outcome }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('SessionProvider.extend() — single-flight', () => {
  it('two concurrent 401s share ONE POST /auth/refresh and both replay with the new token', async () => {
    const { refreshBodies, dataCalls } = stubRotatingApi()
    const { router, outcome } = renderConcurrentRequests()

    await waitFor(() => expect(outcome.settled).not.toBeNull())

    // Exactly one refresh, with the session's refresh token.
    expect(refreshBodies.map((b) => JSON.parse(b))).toEqual([{ refreshToken: 'refresh-1' }])
    // Both requests went out with the old token, got 401, and were replayed with the new one.
    for (const path of ['/api/v1/resources', '/api/v1/tags']) {
      expect(dataCalls.filter((c) => c.url.startsWith(path)).map((c) => c.authorization)).toEqual([
        'Bearer access-1',
        'Bearer access-2',
      ])
    }
    expect(outcome.settled?.map((s) => s.status)).toEqual(['fulfilled', 'fulfilled'])
    // No /login: the session survived.
    expect(router.state.location.pathname).toBe('/screen')
  })

  it('a 401 that arrives after the refresh completed uses the rotated refresh token, not the revoked one', async () => {
    // /tags answers 401 only after the /resources refresh has already rotated
    // the tokens. A stale closure presenting `refresh-1` again would be refused
    // and would log the user out.
    const { refreshBodies } = stubRotatingApi({
      delayDataMs: (url) => (url.startsWith('/api/v1/tags') ? 60 : 0),
    })
    const { router, outcome } = renderConcurrentRequests()

    await waitFor(() => expect(outcome.settled).not.toBeNull())

    // The revoked `refresh-1` is never presented twice; the late 401 rotates
    // with `refresh-2` (a legitimate second rotation, not a duplicate).
    expect(refreshBodies.map((b) => JSON.parse(b))).toEqual([
      { refreshToken: 'refresh-1' },
      { refreshToken: 'refresh-2' },
    ])
    expect(outcome.settled?.map((s) => s.status)).toEqual(['fulfilled', 'fulfilled'])
    expect(router.state.location.pathname).toBe('/screen')
  })
})

describe('SessionProvider.extend() — keeps the unlock context (t_be545e32)', () => {
  // login() is called WITHOUT a vault key and account on the refresh path, and
  // must keep the current ones (`?? prev.*`). If either fell back to null, the
  // session would lose its account context at the first token refresh
  // (~15 min) and /settings/change-password would ask the user to lock and
  // unlock again instead of showing the form (QA mutant Q3, t_a2cc6e9c).
  it('rotates the tokens but keeps the same account (identifier + wrapped vault key) and vault key', async () => {
    const { refreshBodies } = stubRotatingApi()
    // Synthetic, non-extractable key: only its identity matters here.
    const vaultKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ])
    const start = { ...authenticatedTestSession(), vaultKey }
    const expectedAccount = authenticatedTestSession().account
    const captured: { session: SessionContextValue | null } = { session: null }
    function Capture() {
      captured.session = useSession()
      return <h1>Screen</h1>
    }
    const router = createMemoryRouter(
      [
        {
          path: '/screen',
          element: (
            <SessionProvider initialSession={start}>
              <Capture />
            </SessionProvider>
          ),
        },
        { path: '/login', element: <h1>Login</h1> },
      ],
      { initialEntries: ['/screen'] },
    )
    render(<RouterProvider router={router} />)
    const before = captured.session as SessionContextValue
    expect(before.account).toEqual(expectedAccount)
    expect(before.vaultKey).toBe(vaultKey)

    let newToken: string | undefined
    await act(async () => {
      newToken = await before.extend()
    })

    // The refresh really happened: one POST /auth/refresh, tokens rotated.
    expect(refreshBodies.map((b) => JSON.parse(b))).toEqual([{ refreshToken: 'refresh-1' }])
    expect(newToken).toBe('access-2')
    const after = captured.session as SessionContextValue
    expect(after.accessToken).toBe('access-2')
    expect(after.refreshToken).toBe('refresh-2')
    expect(after.active).toBe(true)
    // ...and the unlock context survived it, unchanged.
    expect(after.account).toEqual(expectedAccount)
    expect(after.account?.identifier).toBe('test-user@example.test')
    expect(after.account?.wrappedVaultKey).toEqual(expectedAccount?.wrappedVaultKey)
    expect(after.account).toBe(start.account)
    expect(after.vaultKey).toBe(vaultKey)
    expect(router.state.location.pathname).toBe('/screen')
  })
})

describe('SessionProvider.extend() — no refresh token', () => {
  it('calls expire(): /login with replace and an empty session', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const captured: { session: SessionContextValue | null } = { session: null }
    function Capture() {
      captured.session = useSession()
      return <Outlet />
    }
    // The provider sits in a layout route so it stays mounted across the
    // navigation and the captured session reflects its state after expire().
    const router = createMemoryRouter(
      [
        {
          element: (
            <SessionProvider initialSession={{ ...authenticatedTestSession(), refreshToken: null }}>
              <Capture />
            </SessionProvider>
          ),
          children: [
            { path: '/settings', element: <h1>Settings</h1> },
            { path: '/screen', element: <h1>Screen</h1> },
            { path: '/login', element: <h1>Login</h1> },
          ],
        },
      ],
      // A previous entry in history, so `replace` vs `push` is observable.
      { initialEntries: ['/settings', '/screen'], initialIndex: 1 },
    )
    render(<RouterProvider router={router} />)
    const session = captured.session as SessionContextValue
    expect(session.active).toBe(true)

    let rejection: unknown
    await act(async () => {
      await session.extend().catch((e: unknown) => {
        rejection = e
      })
    })

    expect(rejection).toBeInstanceOf(Error)
    expect((rejection as Error).message).toBe('No refresh token')
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
    expect(router.state.historyAction).toBe('REPLACE')
    await screen.findByRole('heading', { name: 'Login', level: 1 })
    // Session emptied, and no refresh request was attempted.
    expect(captured.session?.accessToken).toBeNull()
    expect(captured.session?.refreshToken).toBeNull()
    expect(captured.session?.active).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
