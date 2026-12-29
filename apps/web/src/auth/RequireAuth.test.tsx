import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '../queryClient'
import { buildRoutes, routes } from '../routes'
import { useSession } from './SessionProvider'
import { authenticatedTestSession as activeSession } from './testSession'

/**
 * Session auth guard (task t_a96da1c1).
 *
 * The route table already fails closed for paths it does not own (`/` and `*`,
 * FE-001i/FE-001j). This suite covers the session half: a *known* screen
 * (/vault, /settings, ...) redirects to /login when no in-memory session is
 * active, and a failed token refresh ends the session and lands on /login.
 *
 * Test data is synthetic: the tokens below are opaque placeholder strings, not
 * real JWTs, and no request leaves the test (fetch is stubbed where used).
 */

const SHELL_PATHS = ['/vault', '/resources/res-1', '/folders', '/tags', '/settings', '/generator']

function renderRouter(router: ReturnType<typeof createMemoryRouter>) {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('RequireAuth — unauthenticated access to a known screen', () => {
  it.each(SHELL_PATHS)('redirects %s to /login when no session is active', (path) => {
    const router = renderRouter(createMemoryRouter(routes, { initialEntries: [path] }))

    expect(router.state.location.pathname).toBe('/login')
    expect(screen.getByRole('heading', { level: 1, name: 'Login' })).toBeTruthy()
  })

  it.each(SHELL_PATHS)('never renders the authenticated shell for %s without a session', (path) => {
    renderRouter(createMemoryRouter(routes, { initialEntries: [path] }))

    expect(screen.queryByRole('banner')).toBeNull()
    expect(screen.queryByRole('complementary')).toBeNull()
  })

  it('replaces the guarded history entry so Back does not re-enter it', async () => {
    const router = renderRouter(
      createMemoryRouter(routes, { initialEntries: ['/unlock', '/settings'] }),
    )

    expect(router.state.location.pathname).toBe('/login')
    expect(router.state.historyAction).toBe('REPLACE')

    await act(async () => {
      await router.navigate(-1)
    })

    expect(router.state.location.pathname).toBe('/unlock')
  })

  it('redirects an in-app navigation to a known screen when no session is active', async () => {
    const router = renderRouter(createMemoryRouter(routes, { initialEntries: ['/unlock'] }))

    await act(async () => {
      await router.navigate('/vault')
    })

    expect(router.state.location.pathname).toBe('/login')
    expect(screen.queryByRole('banner')).toBeNull()
  })
})

describe('RequireAuth — authenticated access', () => {
  it.each(SHELL_PATHS)('renders %s inside the shell when a session is active', (path) => {
    const router = renderRouter(
      createMemoryRouter(buildRoutes({ initialSession: activeSession() }), {
        initialEntries: [path],
      }),
    )

    expect(router.state.location.pathname).toBe(path)
    expect(screen.getByRole('banner')).toBeTruthy()
    expect(screen.getByRole('complementary')).toBeTruthy()
  })

  it('still fails closed for unknown paths when a session is active', () => {
    const router = renderRouter(
      createMemoryRouter(buildRoutes({ initialSession: activeSession() }), {
        initialEntries: ['/no/such/route'],
      }),
    )

    expect(router.state.location.pathname).toBe('/login')
  })

  it('guards known screens again once the session is cleared', async () => {
    let clearSession: (() => void) | undefined
    function ClearProbe() {
      clearSession = useSession().clear
      return <p>probe</p>
    }
    const table = buildRoutes({ initialSession: activeSession() })
    // Mount the probe under the root layout so it shares the app's session.
    table[0].children = [...(table[0].children ?? []), { path: '/probe', element: <ClearProbe /> }]
    const router = renderRouter(createMemoryRouter(table, { initialEntries: ['/probe'] }))

    // Session active: the known screen is reachable.
    await act(async () => {
      await router.navigate('/vault')
    })
    expect(router.state.location.pathname).toBe('/vault')

    await act(async () => {
      await router.navigate('/probe')
    })
    act(() => clearSession?.())

    await act(async () => {
      await router.navigate('/vault')
    })
    expect(router.state.location.pathname).toBe('/login')
  })
})

describe('session — lock from a guarded screen', () => {
  it('lands on /unlock, not /login, when the user locks the vault', async () => {
    const user = userEvent.setup()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).endsWith('/auth/lock')
          ? new Response(JSON.stringify({ status: 'locked' }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            })
          : new Response(
              JSON.stringify({ header: { status: 'success', code: 200 }, body: { data: [] } }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
      ),
    )
    const router = renderRouter(
      createMemoryRouter(buildRoutes({ initialSession: activeSession() }), {
        initialEntries: ['/vault'],
      }),
    )

    await user.click(screen.getByRole('button', { name: /lock vault/i }))

    // Clearing the session must not let the guard win the race and send the
    // user to /login instead of the unlock screen.
    await waitFor(() => expect(router.state.location.pathname).toBe('/unlock'))
    expect(screen.getByRole('heading', { level: 1, name: 'Unlock' })).toBeTruthy()

    // And the session really ended: a known screen redirects again.
    await act(async () => {
      await router.navigate('/vault')
    })
    expect(router.state.location.pathname).toBe('/login')
  })
})

describe('session — failed token refresh redirects to /login', () => {
  it('clears the session and lands on /login when POST /auth/refresh fails', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/refresh')) {
        return new Response(JSON.stringify({ message: 'Refresh token revoked' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      // Any page data request: an empty, well-formed envelope.
      return new Response(
        JSON.stringify({ header: { status: 'success', code: 200 }, body: { data: [] } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    // 30 s left: inside the auto-lock banner's 60 s warning window, so the
    // "Extend session" control (which calls POST /auth/refresh) is shown.
    const router = renderRouter(
      createMemoryRouter(buildRoutes({ initialSession: activeSession(30 * 1000) }), {
        initialEntries: ['/vault'],
      }),
    )

    await user.click(await screen.findByRole('button', { name: /extend session/i }))

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
    expect(router.state.historyAction).toBe('REPLACE')
    expect(screen.queryByRole('banner')).toBeNull()
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/auth/refresh'))).toBe(
      true,
    )

    // The session is really gone: a known screen now redirects again.
    await act(async () => {
      await router.navigate('/settings')
    })
    expect(router.state.location.pathname).toBe('/login')
  })
})
