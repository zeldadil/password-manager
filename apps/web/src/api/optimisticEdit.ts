/** @license
 * Optimistic resource edit — FE-003i (t_c7258993).
 *
 * `startOptimisticEdit` shows the edited metadata at once (overlay in
 * `stores/resourceSaveStore`), runs the PATCH, and:
 *  - on success, refetches the vault lists and the detail metadata, then drops
 *    the overlay (after the refetch, so the old values never flash back);
 *  - on an API error, rolls back (drops the overlay), refetches so the screen
 *    shows the server's state, and leaves a notice for /vault naming the
 *    resource and the reason. When the outcome is unknown (no reply, malformed
 *    reply, 5xx), the notice does not claim "not saved": it says the vault now
 *    shows what the server has.
 *
 * It is detached from any component: the form navigates away as soon as the
 * request is under way. The caller must therefore pass a `send` that needs no
 * plaintext secret: the body is prepared (and any new password encrypted) on
 * the form first (`prepareResourceUpdate`).
 *
 * AR-2: notices are built from fixed texts and the resource name only; a
 * server message or error detail is never echoed.
 */

import type { QueryClient } from '@tanstack/react-query'
import { ApiError } from './errors'
import { useResourceSaveStore, type ResourceMetadataPatch } from '../stores/resourceSaveStore'

export const EDIT_MESSAGES = Object.freeze({
  rejected: (name: string) => `The server rejected the changes to “${name}”. Nothing was saved.`,
  forbidden: (name: string) => `You do not have permission to change “${name}”. Nothing was saved.`,
  gone: (name: string) => `“${name}” no longer exists. Nothing was saved.`,
  unconfirmed: (name: string) =>
    `The changes to “${name}” could not be confirmed. The vault now shows what the server has.`,
  failed: (name: string) => `Could not save the changes to “${name}”. Nothing was saved.`,
})

/** `discarded`: the session that started the edit ended before the answer. */
export type EditOutcome = 'saved' | 'failed' | 'discarded'

export interface OptimisticEditOptions {
  queryClient: QueryClient
  resourceId: string
  /** The name the vault shows once rolled back (the name before the edit). */
  resourceName: string
  /** Metadata to show while the request runs (allow-listed by the store). */
  patch: ResourceMetadataPatch
  /** Sends the prepared PATCH; must not need any plaintext secret. */
  send: () => Promise<unknown>
}

function describeFailure(error: unknown, name: string): { message: string; canEditAgain: boolean } {
  if (error instanceof ApiError && error.kind === 'http') {
    const status = error.httpStatus
    if (status === 400) return { message: EDIT_MESSAGES.rejected(name), canEditAgain: true }
    if (status === 403) return { message: EDIT_MESSAGES.forbidden(name), canEditAgain: true }
    if (status === 404) return { message: EDIT_MESSAGES.gone(name), canEditAgain: false }
    if (status > 0 && status < 500)
      return { message: EDIT_MESSAGES.failed(name), canEditAgain: true }
  }
  // No reply, a malformed reply, a 5xx or an unexpected throw: the server
  // may have committed the change.
  return { message: EDIT_MESSAGES.unconfirmed(name), canEditAgain: true }
}

async function refetch(queryClient: QueryClient, resourceId: string): Promise<void> {
  queryClient.removeQueries({ queryKey: ['resource-form', 'resource', resourceId] })
  try {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['resources'] }),
      queryClient.invalidateQueries({ queryKey: ['resource-metadata', resourceId] }),
    ])
  } catch {
    // A failed refetch is shown by the screens' own error states.
  }
}

/**
 * Apply `patch` now, send, then confirm or roll back. Never rejects.
 *
 * The edit belongs to the session that started it. If that session ends
 * (lock, sign-out, expiry: `reset()` bumps the store generation) before the
 * PATCH answers, the answer is ignored: no rollback, no notice, no refetch.
 * The store was already emptied, and a notice naming the resource would be
 * shown to whoever unlocks or signs in next (SEC-001 D6).
 */
export function startOptimisticEdit({
  queryClient,
  resourceId,
  resourceName,
  patch,
  send,
}: OptimisticEditOptions): Promise<EditOutcome> {
  const store = useResourceSaveStore.getState()
  const { generation } = store
  const ticket = store.begin(resourceId, patch)
  const stillValid = () => useResourceSaveStore.getState().generation === generation
  return send().then(
    async () => {
      if (!stillValid()) return 'discarded' as const
      await refetch(queryClient, resourceId)
      // Ended during the refetch: reset() already dropped the overlay.
      if (!stillValid()) return 'discarded' as const
      useResourceSaveStore.getState().settle(resourceId, ticket)
      return 'saved' as const
    },
    async (error: unknown) => {
      if (!stillValid()) return 'discarded' as const
      useResourceSaveStore.getState().settle(resourceId, ticket)
      // 401 here means the refresh was refused: the session has ended and
      // its state was reset; a notice would leak into the next session.
      if (!(error instanceof ApiError && error.isUnauthorized)) {
        useResourceSaveStore
          .getState()
          .notify({ resourceId, resourceName, ...describeFailure(error, resourceName) })
      }
      await refetch(queryClient, resourceId)
      return 'failed' as const
    },
  )
}
