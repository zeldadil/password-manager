/**
 * QA probe (t_a2cc6e9c review, NOT part of the PR): a token refresh must keep the
 * session's account context (identifier + wrapped vault key), otherwise the
 * change-password page becomes unusable after the first refresh. Pins the
 * `account ?? prev.account` branch of SessionProvider.login(), which the PR's own
 * suites leave unpinned (reviewer mutant Q3 survives 553 web + 27 integration).
 * Synthetic data only; fetch stubbed.
 */
import { act, render, waitFor } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { SessionProvider, useSession, type SessionContextValue } from './SessionProvider'
import { authenticatedTestSession } from './testSession'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('QA probe: extend() (token refresh) keeps the account context needed by the password change', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(
        JSON.stringify({ accessToken: 'access-2', refreshToken: 'refresh-2', expiresIn: 900, tokenType: 'Bearer' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ),
  )
  const probe: { s: SessionContextValue | null } = { s: null }
  function Probe() {
    probe.s = useSession()
    return null
  }
  const initial = authenticatedTestSession()
  const router = createMemoryRouter(
    [{ path: '*', element: <SessionProvider initialSession={initial}><Probe /></SessionProvider> }],
    { initialEntries: ['/settings/change-password'] },
  )
  render(<RouterProvider router={router} />)
  await waitFor(() => expect(probe.s?.active).toBe(true))
  await act(async () => {
    await probe.s!.extend()
  })
  await waitFor(() => expect(probe.s?.accessToken).toBe('access-2'))
  expect(probe.s?.account).toEqual(initial.account)
})
