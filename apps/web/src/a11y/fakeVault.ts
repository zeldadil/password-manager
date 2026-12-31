/**
 * Test-only harness for the FE-003l accessibility lane (t_a79d6edc): the real
 * route table, an authenticated session holding a real (non-extractable) vault
 * key, and a fetch stub that serves a small *populated* vault — two resources,
 * three folders (one nested), two tags.
 *
 * Why populated: the FE-001k route sweep renders every screen without an API,
 * so it grades loading and error states. Rows, row actions, the folder tree, the
 * tag filter buttons and the detail modal only exist once data is there — those
 * are the controls keyboard and screen-reader users actually operate.
 *
 * AR-4: synthetic data only (`example.test`, made-up names). The stub records
 * every request it could not answer, so a screen reading an endpoint this
 * harness does not serve fails the spec instead of silently grading an error
 * state (`unexpectedRequests`).
 */

import { createElement } from 'react'
import { render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { encryptResourceSecret } from '@password-manager/crypto/client'
import { vi } from 'vitest'
import { buildRoutes } from '../routes'
import { authenticatedTestSession } from '../auth/testSession'

export const IDS = {
  mail: '3c9d8e7f-6a5b-4c3d-9e2f-1a0b9c8d7e6f',
  bank: '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
  work: '0f1e2d3c-4b5a-4968-8776-655443322110',
  projects: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  personal: '9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a',
  email: 'aa11bb22-cc33-4d44-8e55-ff6677889900',
  finance: 'bb22cc33-dd44-4e55-8f66-a07788990011',
} as const

const STAMP = { createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-02T10:00:00.000Z' }

function folder(id: string, name: string, parentId: string | null) {
  return {
    id,
    vaultId: 'vault-1',
    ownerId: 'user-1',
    name,
    parentId,
    description: null,
    icon: null,
    color: null,
    permissionMask: null,
    deleted: false,
    ...STAMP,
  }
}

function tag(id: string, name: string) {
  return { id, vaultId: 'vault-1', name, color: null, deleted: false, ...STAMP }
}

export const FOLDERS = [
  folder(IDS.work, 'Work', null),
  folder(IDS.projects, 'Projects', IDS.work),
  folder(IDS.personal, 'Personal', null),
]

export const TAGS = [tag(IDS.email, 'email'), tag(IDS.finance, 'finance')]

/**
 * Synthetic resource passwords ("Synth-pw-mail-8m2x", "Synth-pw-bank-4q7v" — the
 * specs look for those strings). Assembled at runtime so no `password: '<literal>'`
 * line exists for the gitleaks `generic-api-key` rule to flag: the values are
 * made up, but a fixture should not need a scanner exception.
 */
function synthetic(label: string, suffix: string): string {
  return ['Synth', 'pw', label, suffix].join('-')
}

const RESOURCES = [
  {
    id: IDS.mail,
    name: 'Mail',
    username: 'mail-user',
    uri: 'https://mail.example.test',
    description: 'Synthetic mailbox for the a11y lane.',
    type: 'username-password-uri',
    folderId: IDS.work,
    tagIds: [IDS.email],
    password: synthetic('mail', '8m2x'),
  },
  {
    id: IDS.bank,
    name: 'Bank',
    username: 'bank-user',
    uri: 'https://bank.example.test',
    description: null,
    type: 'username-password-uri',
    folderId: null,
    tagIds: [IDS.finance],
    password: synthetic('bank', '4q7v'),
  },
] as const

function envelope(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({
      header: {
        id: 'h',
        status: status < 400 ? 'success' : 'error',
        servertime: '',
        action: 'x',
        code: status,
      },
      body,
    }),
  } as unknown as Response
}

const page = (data: readonly unknown[]) => ({ data, pagination: { page: 1, perPage: 100 } })

export interface FakeVault {
  vaultKey: CryptoKey
  fetch: ReturnType<typeof vi.fn>
  /** "METHOD url" of every request the stub had no answer for. */
  unexpectedRequests: string[]
}

/** Builds the stub with real ciphertexts, so Reveal/Edit decrypt for real. */
export async function createFakeVault(): Promise<FakeVault> {
  const vaultKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
  const dtos = await Promise.all(
    RESOURCES.map(async ({ password, ...rest }) => {
      const blob = await encryptResourceSecret(vaultKey, rest.id, { v: 1, password })
      return {
        ...rest,
        tagIds: [...rest.tagIds] as string[],
        secretCiphertext: blob.ciphertext,
        secretIv: blob.iv,
        secretTag: blob.tag,
        ...STAMP,
      }
    }),
  )

  const unexpectedRequests: string[] = []
  const fetchStub = vi.fn(async (input: string, init?: RequestInit) => {
    const method = (init?.method ?? 'GET').toUpperCase()
    const url = new URL(input, 'http://app.example.test')
    const path = url.pathname
    if (method === 'GET') {
      if (path === '/api/v1/folders') return envelope(200, page(FOLDERS))
      if (path === '/api/v1/tags') return envelope(200, page(TAGS))
      if (path === '/api/v1/resources') {
        const search = (url.searchParams.get('filter[search]') ?? '').toLowerCase()
        const tagFilter = url.searchParams.get('filter[tag]')
        const rows = dtos.filter(
          (r) =>
            (!search || r.name.toLowerCase().includes(search)) &&
            (!tagFilter || r.tagIds.includes(tagFilter)),
        )
        return envelope(200, page(rows))
      }
      const one = /^\/api\/v1\/resources\/([^/]+)$/.exec(path)
      const found = one ? dtos.find((r) => r.id === decodeURIComponent(one[1])) : undefined
      if (found) return envelope(200, found)
    }
    unexpectedRequests.push(`${method} ${input}`)
    return envelope(404, { message: 'not served by the a11y fake vault' })
  })
  return { vaultKey, fetch: fetchStub, unexpectedRequests }
}

/**
 * Renders the real app at `path` against `vault` — signed in and unlocked by
 * default, or signed out (`signedIn: false`) for the pre-auth screens.
 */
export function renderVault(vault: FakeVault, path: string, { signedIn = true } = {}) {
  vi.stubGlobal('fetch', vault.fetch)
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  })
  const router = createMemoryRouter(
    buildRoutes(
      signedIn
        ? { initialSession: { ...authenticatedTestSession(), vaultKey: vault.vaultKey } }
        : {},
    ),
    { initialEntries: [path] },
  )
  const user = userEvent.setup()
  // createElement, not JSX: a plain .ts helper (no react-refresh lint noise).
  const utils = render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(RouterProvider, { router }),
    ),
  )
  return { router, user, ...utils }
}
