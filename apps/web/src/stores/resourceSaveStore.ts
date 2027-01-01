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
 * back (the form is gone by then), and the status line announced on /vault
 * after an entry is deleted (t_21e1cd4b): the delete may be confirmed on the
 * edit form, which has unmounted by the time /vault renders.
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

/** One edit still on its way to the server, with its own fields only. */
export interface InFlightEdit {
  token: number
  patch: ResourceMetadataPatch
}

export interface PendingEdit {
  /** The latest edit's token. */
  token: number
  /** What the vault shows: the in-flight edits merged, oldest first. */
  patch: ResourceMetadataPatch
  /** Each in-flight edit of this resource, oldest first. */
  edits: readonly InFlightEdit[]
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
  /**
   * Session generation, bumped by `reset()`. An edit started in an earlier
   * generation belongs to a session that has ended (lock, sign-out, expiry):
   * its late answer must not touch the store (no rollback, no notice).
   */
  generation: number
  /** Show `patch` for `resourceId` until `settle` is called with the token. */
  begin: (resourceId: string, patch: ResourceMetadataPatch) => number
  /**
   * Drop this edit's own fields from the overlay. The fields of other edits
   * of the same resource still in flight stay shown.
   */
  settle: (resourceId: string, token: number) => void
  notify: (notice: Omit<SaveNotice, 'id'>) => void
  dismiss: (noticeId: number) => void
  /** Status line for /vault (polite live region), e.g. after a delete; null = none. */
  announcement: string | null
  announce: (message: string) => void
  clearAnnouncement: () => void
  reset: () => void
}

let counter = 0

function merge(edits: readonly InFlightEdit[]): ResourceMetadataPatch {
  return edits.reduce<ResourceMetadataPatch>((acc, edit) => ({ ...acc, ...edit.patch }), {})
}

export const useResourceSaveStore = create<ResourceSaveState>()((set) => ({
  pending: {},
  notices: [],
  announcement: null,
  generation: 0,
  begin: (resourceId, patch) => {
    const ticket = ++counter
    set((state) => {
      // A newer edit keeps the fields of an older one still in flight.
      const edits = [
        ...(state.pending[resourceId]?.edits ?? []),
        { token: ticket, patch: sanitizePatch({ ...patch }) },
      ]
      return {
        pending: { ...state.pending, [resourceId]: { token: ticket, patch: merge(edits), edits } },
      }
    })
    return ticket
  },
  settle: (resourceId, ticket) =>
    set((state) => {
      const entry = state.pending[resourceId]
      if (!entry?.edits.some((edit) => edit.token === ticket)) return state
      const next = { ...state.pending }
      const edits = entry.edits.filter((edit) => edit.token !== ticket)
      if (edits.length === 0) delete next[resourceId]
      else next[resourceId] = { token: edits[edits.length - 1].token, patch: merge(edits), edits }
      return { pending: next }
    }),
  notify: (notice) =>
    set((state) => ({ notices: [...state.notices, { ...notice, id: ++counter }] })),
  dismiss: (noticeId) =>
    set((state) => ({ notices: state.notices.filter((n) => n.id !== noticeId) })),
  announce: (message) => set({ announcement: message }),
  clearAnnouncement: () => set({ announcement: null }),
  reset: () =>
    set((state) => ({
      pending: {},
      notices: [],
      announcement: null,
      generation: state.generation + 1,
    })),
}))

/** `row` with its pending edit applied (and `pendingSave: true`), or `row` itself. */
export function overlayRow<T extends { id: string }>(
  row: T,
  pending: Readonly<Record<string, PendingEdit>>,
): T & { pendingSave?: boolean } {
  const edit = pending[row.id]
  return edit ? { ...row, ...edit.patch, pendingSave: true } : row
}
