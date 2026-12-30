/**
 * Shell navigation keeps the in-memory session (t_8654c4d8, criterion 2).
 *
 * SEC-001: the access token and the vault key are held in memory only, so a
 * document load drops them. This drives the real unlock form (pm-v1, derivation
 * faked as in UnlockPage.test.tsx), then clicks the sidebar's Tags link and
 * checks — from inside the Tags route — that the session is still unlocked and
 * holds the same vault key the unlock produced.
 *
 * The Tags screen is replaced by a probe that reads useSession(): the real
 * TagsPage is covered by TagsPage.test.tsx; here only the session matters.
 */
import { createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useSession } from '../../auth/SessionProvider'
import {
  FAKE_UNWRAPPED_VAULT_KEY,
  jsonResponse,
  unlockOkBody,
  withPrelogin,
} from '../../auth/testPmV1'
import { createQueryClient } from '../../queryClient'
import { buildRoutes } from '../../routes'

vi.mock('@password-manager/crypto/client', async (importOriginal) =>
  (await import('../../auth/testPmV1')).mockCryptoClient(await importOriginal<object>()),
)

vi.mock('../../pages/TagsPage', () => ({
  default: function TagsSessionProbe() {
    const { active, accessToken, vaultKey } = useSession()
    return (
      <section>
        <h1>Tags</h1>
        <output data-testid="session-active">{String(active)}</output>
        <output data-testid="session-token">{accessToken ?? 'none'}</output>
        <output data-testid="session-vault-key">
          {vaultKey === FAKE_UNWRAPPED_VAULT_KEY ? 'unlock-vault-key' : vaultKey ? 'other' : 'none'}
        </output>
      </section>
    )
  },
}))

const emptyList = () =>
  jsonResponse(200, {
    header: { id: 'h', status: 'success', servertime: '', action: 'List', code: 200 },
    body: { data: [], pagination: { page: 1, perPage: 100 } },
  })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('PrimaryNav — navigation keeps the unlocked session (t_8654c4d8)', () => {
  it('unlock, then click Tags: the session is still unlocked and the vault key is still present', async () => {
    const user = userEvent.setup()
    vi.stubGlobal(
      'fetch',
      withPrelogin(async (input: string) =>
        input === '/auth/unlock' ? jsonResponse(200, unlockOkBody()) : emptyList(),
      ),
    )
    // Production route table, signed out: the session only exists once the
    // unlock form has run.
    const router = createMemoryRouter(buildRoutes(), { initialEntries: ['/unlock'] })
    render(
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )

    await user.type(screen.getByLabelText('Email'), 'nav-user@example.test')
    await user.type(screen.getByLabelText('Master password'), 'nav-test-master-password-001')
    await user.click(screen.getByRole('button', { name: 'Unlock' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/vault'))

    // react-router commits the /vault render in a transition: wait for the shell.
    expect(await screen.findByRole('heading', { level: 1, name: 'Vault' })).toBeTruthy()
    const nav = await screen.findByRole('navigation', { name: 'Primary' })
    const tagsLink = within(nav).getByRole('link', { name: 'Tags' })
    const click = createEvent.click(tagsLink, { button: 0 })
    fireEvent(tagsLink, click)

    // Client-side: the browser's own navigation was cancelled, the router pushed.
    expect(click.defaultPrevented).toBe(true)
    await waitFor(() => expect(router.state.location.pathname).toBe('/tags'))
    expect(router.state.historyAction).toBe('PUSH')

    expect(await screen.findByRole('heading', { level: 1, name: 'Tags' })).toBeTruthy()
    expect(screen.getByTestId('session-active').textContent).toBe('true')
    expect(screen.getByTestId('session-token').textContent).toBe('tok')
    expect(screen.getByTestId('session-vault-key').textContent).toBe('unlock-vault-key')
  })
})
