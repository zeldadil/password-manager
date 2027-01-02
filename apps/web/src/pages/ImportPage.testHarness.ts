/**
 * Test-only harness for the import screen (t_810a63ad): the real route table,
 * an unlocked session with a real (non-extractable) vault key, and a fetch stub
 * for GET /folders, /tags, /resources (the duplicate check) and
 * POST /resources (the creates), which it records.
 *
 * **Never import this from application code** (ImportPage.test.tsx enforces
 * it). It lives under `src/` because `tsc -b` type-checks the test files of
 * `src/` and the web Docker image copies `apps/web` only.
 *
 * AR-4: synthetic data only (`.test` URLs, made-up names); secrets are
 * generated per run by the tests.
 */

import { createElement } from 'react'
import { render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { vi } from 'vitest'
import { buildRoutes } from '../routes'
import { authenticatedTestSession } from '../auth/testSession'

const STAMP = { createdAt: '2027-01-01T10:00:00.000Z', updatedAt: '2027-01-01T10:00:00.000Z' }

export const HARNESS_FOLDERS = [
  {
    id: '5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a',
    vaultId: 'vault-1',
    ownerId: 'user-1',
    name: 'Imported',
    parentId: null,
    description: null,
    icon: null,
    color: null,
    permissionMask: null,
    deleted: false,
    ...STAMP,
  },
]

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

export interface RecordedPost {
  body: Record<string, unknown>
}

/** What the stub answers to one POST: a status (201 = created), or a network failure. */
export type PostAnswer = number | 'network'

export interface ImportHarnessOptions {
  /** Resources already in the vault (metadata only), for the duplicate check. */
  existing?: Array<{ name: string; uri: string | null; username: string | null }>
  /** Serve full pages forever, so listAllPages stops at its cap (`complete: false`). */
  incompleteVault?: boolean
  /** Answer for the n-th POST (0-based) and its body. Default: 201. */
  answer?: (n: number, body: Record<string, unknown>) => PostAnswer
  /** Hold every POST until `release()` is called. */
  gatePosts?: boolean
}

export interface ImportHarness {
  vaultKey: CryptoKey
  fetch: ReturnType<typeof vi.fn>
  posts: RecordedPost[]
  /** Every request as "METHOD path". */
  requests: string[]
  unexpectedRequests: string[]
  inFlight: () => number
  peakInFlight: () => number
  /** Release up to `count` held POSTs (all by default). */
  release: (count?: number) => void
  held: () => number
}

export async function createImportHarness(
  options: ImportHarnessOptions = {},
): Promise<ImportHarness> {
  const vaultKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
  const base = {
    description: null,
    type: 'username-password-uri',
    folderId: null,
    tagIds: [],
    secretCiphertext: 'AA==',
    secretIv: 'AAAAAAAAAAAAAAAA',
    secretTag: 'AAAAAAAAAAAAAAAAAAAAAA==',
    ...STAMP,
  }
  const existing = (options.existing ?? []).map((r, i) => ({
    ...base,
    id: `00000000-0000-4000-9000-${String(i + 1).padStart(12, '0')}`,
    ...r,
  }))
  const fullPage = Array.from({ length: 100 }, (_, i) => ({
    ...base,
    id: `00000000-0000-4000-a000-${String(i + 1).padStart(12, '0')}`,
    name: `Filler ${i + 1}`,
    uri: null,
    username: null,
  }))

  const posts: RecordedPost[] = []
  const requests: string[] = []
  const unexpectedRequests: string[] = []
  const waiting: Array<() => void> = []
  let inFlight = 0
  let peak = 0

  const fetchStub = vi.fn(async (input: string, init?: RequestInit) => {
    const method = (init?.method ?? 'GET').toUpperCase()
    const url = new URL(input, 'http://app.example.test')
    const path = url.pathname
    requests.push(`${method} ${path}`)
    if (method === 'GET') {
      if (path === '/api/v1/folders') return envelope(200, page(HARNESS_FOLDERS))
      if (path === '/api/v1/tags') return envelope(200, page([]))
      if (path === '/api/v1/resources') {
        return envelope(200, page(options.incompleteVault ? fullPage : existing))
      }
      if (/^\/api\/v1\/resources\/[^/]+$/.test(path)) {
        return envelope(404, { message: 'Not found' })
      }
    }
    if (method === 'POST' && path === '/api/v1/resources') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      const n = posts.length
      posts.push({ body })
      inFlight += 1
      peak = Math.max(peak, inFlight)
      try {
        if (options.gatePosts) await new Promise<void>((resolve) => waiting.push(resolve))
        const answer = options.answer?.(n, body) ?? 201
        if (answer === 'network') throw new TypeError('Failed to fetch')
        return envelope(answer, answer === 201 ? { ...body, ...STAMP } : { message: 'failed' })
      } finally {
        inFlight -= 1
      }
    }
    unexpectedRequests.push(`${method} ${input}`)
    return envelope(404, { message: 'not served by the import harness' })
  })

  return {
    vaultKey,
    fetch: fetchStub,
    posts,
    requests,
    unexpectedRequests,
    inFlight: () => inFlight,
    peakInFlight: () => peak,
    release: (count = waiting.length) => {
      for (const resolve of waiting.splice(0, count)) resolve()
    },
    held: () => waiting.length,
  }
}

/** Renders the real app at `path`, signed in and unlocked with the harness key. */
export function renderImport(h: ImportHarness, path = '/import') {
  vi.stubGlobal('fetch', h.fetch)
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  })
  const router = createMemoryRouter(
    buildRoutes({ initialSession: { ...authenticatedTestSession(), vaultKey: h.vaultKey } }),
    { initialEntries: [path] },
  )
  const user = userEvent.setup()
  const utils = render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(RouterProvider, { router }),
    ),
  )
  return { router, user, queryClient, ...utils }
}

/**
 * A picked CSV file. jsdom's File has no `arrayBuffer()` (a real browser API the
 * parser uses), so the bytes are attached here.
 */
export function csvFile(text: string, name = 'passwords.csv'): File {
  const bytes = new TextEncoder().encode(text)
  const file = new File([bytes], name, { type: 'text/csv' })
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  })
  return file
}
