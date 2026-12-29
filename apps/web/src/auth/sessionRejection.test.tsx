import { act, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildRoutes } from '../routes'
import { authenticatedTestSession } from './testSession'

/**
 * Session rejected by the API → /login (t_347b66a1, follow-up of t_a96da1c1).
 *
 * For each data screen (VaultPage, TagsPage): the API answers the screen's
 * first read with 401, the screen asks for a token refresh, the refresh is
 * refused too, so the session is unrecoverable. The app must then clear the
 * in-memory session and land on /login with `replace` (the rejected screen
 * never stays in history).
 *
 * Test data is synthetic: tokens are opaque placeholders from
 * authenticatedTestSession(), never real JWTs, and fetch is stubbed — no
 * request leaves the test.
 */

const SCREENS = [
  { name: 'VaultPage', path: '/vault', apiPath: '/api/v1/resources' },
  { name: 'TagsPage', path: '/tags', apiPath: '/api/v1/tags' },
] as const

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const unauthorizedEnvelope = {
  header: { status: 'error', code: 401, message: 'Unauthorized' },
  body: { error: { code: 'UNAUTHORIZED', message: 'Session rejected' } },
}

interface Call {
  url: string
  method: string
  body: string | undefined
  authorization: string | null
}

/** fetch stub: every API read and every refresh is rejected with 401. */
function stubRejectingApi(): Call[] {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? init.body : undefined,
        authorization: new Headers(init?.headers).get('Authorization'),
      })
      return json(401, unauthorizedEnvelope)
    }),
  )
  return calls
}

function renderScreen(path: string) {
  const router = createMemoryRouter(buildRoutes({ initialSession: authenticatedTestSession() }), {
    // A previous screen in history, so `replace` vs `push` is observable.
    initialEntries: ['/settings', path],
    initialIndex: 1,
  })
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe.each(SCREENS)('$name — API rejects the session', ({ path, apiPath }) => {
  it('401 then a refused refresh lands on /login with replace and an empty session', async () => {
    const calls = stubRejectingApi()
    const router = renderScreen(path)

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'))
    expect(router.state.historyAction).toBe('REPLACE')
    await screen.findByRole('heading', { name: 'Login', level: 1 })

    // The screen's read went out with the session token and got 401...
    const read = calls.find((c) => c.url.startsWith(apiPath))
    expect(read?.authorization).toBe('Bearer access-1')
    // ...then a refresh was attempted with the session's refresh token, and refused.
    const refresh = calls.find((c) => c.method === 'POST' && c.url.endsWith('/auth/refresh'))
    expect(refresh).toBeDefined()
    expect(JSON.parse(refresh?.body ?? '{}')).toEqual({ refreshToken: 'refresh-1' })
    expect(calls.indexOf(read as Call)).toBeLessThan(calls.indexOf(refresh as Call))

    // Session emptied: the guarded screen is no longer reachable, and no new
    // request carries the old token.
    const callsBefore = calls.length
    await act(() => router.navigate(path))
    expect(router.state.location.pathname).toBe('/login')
    expect(calls.slice(callsBefore).filter((c) => c.authorization !== null)).toEqual([])
  })

  it('401 then an accepted refresh retries with the new token and stays on the screen', async () => {
    const calls: Call[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString()
        const authorization = new Headers(init?.headers).get('Authorization')
        calls.push({ url, method: init?.method ?? 'GET', body: undefined, authorization })
        if (url.endsWith('/auth/refresh')) {
          return json(200, {
            accessToken: 'access-2',
            refreshToken: 'refresh-2',
            expiresIn: 900,
            tokenType: 'Bearer',
          })
        }
        if (authorization === 'Bearer access-2') {
          return json(200, {
            header: { status: 'success', code: 200, message: 'OK' },
            body: { data: [], pagination: { page: 1, limit: 50, total: 0 } },
          })
        }
        return json(401, unauthorizedEnvelope)
      }),
    )
    const router = renderScreen(path)

    await waitFor(() =>
      expect(
        calls.some((c) => c.url.startsWith(apiPath) && c.authorization === 'Bearer access-2'),
      ).toBe(true),
    )
    expect(router.state.location.pathname).toBe(path)
    expect(calls.filter((c) => c.url.endsWith('/auth/refresh'))).toHaveLength(1)
  })
})
