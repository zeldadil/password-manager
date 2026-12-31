/** @license
 * VaultPage → resource detail modal wiring (FE-003d, t_79831815) — REAL crypto.
 *
 * Renders the real route table behind RequireAuth with a session that holds a
 * real non-extractable vault key, serves GET /resources and GET /resources/:id
 * from a stub, and checks that "View" opens the detail modal, that Reveal shows
 * the secret decrypted with the shipped `decryptResourceSecret`, and that
 * closing the modal drops the plaintext and returns focus to the opener.
 *
 * AR-4: synthetic data only.
 */

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { encryptResourceSecret } from '@password-manager/crypto/client'
import { buildRoutes } from '../routes'
import { authenticatedTestSession } from '../auth/testSession'

const RESOURCE_ID = '3c9d8e7f-6a5b-4c3d-9e2f-1a0b9c8d7e6f'
const PLAIN_PW = 'Synth-pw-8m2x'

let vaultKey: CryptoKey

beforeAll(async () => {
  vaultKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
})

function ok(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      header: { id: 'h', status: 'success', servertime: '', action: 'x', code: 200 },
      body,
    }),
  } as unknown as Response
}

async function dto() {
  const blob = await encryptResourceSecret(vaultKey, RESOURCE_ID, { v: 1, password: PLAIN_PW })
  return {
    id: RESOURCE_ID,
    name: 'Mail',
    username: 'mail-user',
    uri: 'https://mail.example.test',
    description: null,
    type: 'username-password-uri',
    secretCiphertext: blob.ciphertext,
    secretIv: blob.iv,
    secretTag: blob.tag,
    folderId: null,
    tagIds: [],
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('VaultPage — resource detail modal', () => {
  it('View opens the modal; Reveal decrypts; Close drops the plaintext and restores focus', async () => {
    const resource = await dto()
    const fetchStub = vi.fn(async (input: string) =>
      input.startsWith('/api/v1/resources/')
        ? ok(resource)
        : input.startsWith('/api/v1/folders') || input.startsWith('/api/v1/tags')
          ? ok({ data: [], pagination: { page: 1, perPage: 100 } }) // sidebar (t_37fc5ece, t_d52ceca9)
          : ok({ data: [resource], pagination: { page: 1, perPage: 20 } }),
    )
    vi.stubGlobal('fetch', fetchStub)

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
    })
    const routes: RouteObject[] = buildRoutes({
      initialSession: { ...authenticatedTestSession(), vaultKey },
    })
    const router = createMemoryRouter(routes, { initialEntries: ['/vault'] })
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )

    const user = userEvent.setup()
    const view = await screen.findByRole('button', { name: 'View Mail' })
    expect(view).toHaveAttribute('aria-haspopup', 'dialog')
    await user.click(view)

    const dialog = await screen.findByRole('dialog', { name: 'Mail' })
    expect(within(dialog).getByText('mail-user')).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Reveal password' }))
    expect(await within(dialog).findByText(PLAIN_PW)).toBeInTheDocument()
    // The vault's own requests (the sidebar's folder / tag reads are not in scope here).
    expect(
      fetchStub.mock.calls
        .map((c) => c[0])
        .filter((url) => !url.startsWith('/api/v1/folders') && !url.startsWith('/api/v1/tags')),
    ).toEqual([
      '/api/v1/resources?page=1&per_page=100',
      `/api/v1/resources/${RESOURCE_ID}`,
      `/api/v1/resources/${RESOURCE_ID}`,
    ])

    await user.click(within(dialog).getByRole('button', { name: 'Close' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.body.textContent).not.toContain(PLAIN_PW)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'View Mail' }))

    // Reopening starts masked again: nothing survived the close.
    await user.click(screen.getByRole('button', { name: 'View Mail' }))
    const again = await screen.findByRole('dialog', { name: 'Mail' })
    expect(within(again).getByText('Password hidden')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(PLAIN_PW)
  })
})
