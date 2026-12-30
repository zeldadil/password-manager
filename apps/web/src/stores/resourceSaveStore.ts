import { create } from 'zustand'

/**
 * Optimistic resource edits — FE-003i (t_c7258993).
 *
 * While a resource edit is on its way to the server, the vault list and the
 * detail window show the new metadata at once. This store holds that overlay:
 * one pending patch per resource id, applied on top of the query cache at
 * render time (`overlayRow`). The query cache itself stays the server's truth,
 * so a refetch that lands before the PATCH cannot wipe the optimistic values,
 * and a rollback is just removing the entry.
 *
 * It also holds the notices shown on /vault when an edit fails and is rolled
 * back (the form is gone by then).
 *
 * Security (SEC-001, AR-2): plaintext METADATA only. `sanitizePatch` keeps an
 * allow-list of metadata fields, so a password or the secret triple can never
 * enter, whatever the caller passes. Memory only (Zustand without persistence);
 * `reset()` is called when the session ends (SessionProvider.clear).
 */

/** The metadata fields an optimistic edit may change (ADR-004 Resource). */
export const OVERLAY_FIELDS = [
  'name',
  'username',
  'uri',
  'description',
  'type',
  'folderId',
  'tagIds',
] as const

export interface ResourceMetadataPatch {
  name?: string
  username?: string | null
  uri?: string | null
  description?: string | null
  type?: string
  folderId?: string | null
  tagIds?: string[]
}

/** Allow-listed copy of `input`: only the metadata fields, arrays copied. */
export function sanitizePatch(input: Readonly<Record<string, unknown>>): ResourceMetadataPatch {
  const patch: Record<string, unknown> = {}
  for (const field of OVERLAY_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(input, field)) continue
    const value = input[field]
    patch[field] = Array.isArray(value) ? [...value] : value
  }
  return patch as ResourceMetadataPatch
}

export interface PendingEdit {
  token: number
  patch: ResourceMetadataPatch
}

export interface SaveNotice {
  id: number
  resourceId: string
  /** The name the vault shows for it (plaintext metadata). */
  resourceName: string
  message: string
  /** False when retrying makes no sense (the resource is gone). */
  canEditAgain: boolean
}

export interface ResourceSaveState {
  pending: Readonly<Record<string, PendingEdit>>
  notices: readonly SaveNotice[]
  /** Show `patch` for `resourceId` until `settle` is called with the token. */
  begin: (resourceId: string, patch: ResourceMetadataPatch) => number
  /** Drop the overlay, unless a newer edit of the same resource replaced it. */
  settle: (resourceId: string, token: number) => void
  notify: (notice: Omit<SaveNotice, 'id'>) => void
  dismiss: (noticeId: number) => void
  reset: () => void
}

let counter = 0

export const useResourceSaveStore = create<ResourceSaveState>()((set) => ({
  pending: {},
  notices: [],
  begin: (resourceId, patch) => {
    const token = ++counter
    set((state) => ({
      pending: {
        ...state.pending,
        [resourceId]: {
          token,
          // A newer edit keeps the fields of an older one still in flight.
          patch: { ...state.pending[resourceId]?.patch, ...sanitizePatch({ ...patch }) },
        },
      },
    }))
    return token
  },
  settle: (resourceId, token) =>
    set((state) => {
      if (state.pending[resourceId]?.token !== token) return state
      const next = { ...state.pending }
      delete next[resourceId]
      return { pending: next }
    }),
  notify: (notice) =>
    set((state) => ({ notices: [...state.notices, { ...notice, id: ++counter }] })),
  dismiss: (noticeId) =>
    set((state) => ({ notices: state.notices.filter((n) => n.id !== noticeId) })),
  reset: () => set({ pending: {}, notices: [] }),
}))

/** `row` with its pending edit applied (and `pendingSave: true`), or `row` itself. */
export function overlayRow<T extends { id: string }>(
  row: T,
  pending: Readonly<Record<string, PendingEdit>>,
): T & { pendingSave?: boolean } {
  const edit = pending[row.id]
  return edit ? { ...row, ...edit.patch, pendingSave: true } : row
}
