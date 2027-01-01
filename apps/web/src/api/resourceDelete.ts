/** @license
 * Delete a vault entry — t_21e1cd4b.
 *
 * Wire contract (ADR-004 deleteResource): `DELETE /api/v1/resources/:id` is a
 * soft delete (the server sets `deleted`), authorised on the server for the
 * Update level or above. 403 = not allowed, 404 = no such entry (already
 * deleted, or never visible to this user).
 *
 * After a confirmed delete, `forgetDeletedResource` removes the entry from
 * every cached resource list at once (the vault, its search and tag-filtered
 * variants, the Tags screen: all live under the `['resources', …]` key), drops
 * its cached metadata, then refetches the lists so the count and the rows
 * match the server without a reload.
 *
 * AR-2: nothing secret is involved — a delete carries no body, and the
 * messages below are fixed texts naming the entry, never a server message.
 */

import type { QueryClient } from '@tanstack/react-query'
import { ApiError } from './errors'
import { resourcePath, type ListPagesResult } from './resources'

export const DELETE_MESSAGES = Object.freeze({
  deleted: (name: string) => `“${name}” was deleted.`,
  forbidden: (name: string) =>
    `You do not have permission to delete “${name}”. Nothing was deleted.`,
  gone: (name: string) => `“${name}” no longer exists. It may have been deleted elsewhere.`,
  unconfirmed: (name: string) =>
    `The deletion of “${name}” could not be confirmed. Check your connection and try again.`,
  failed: (name: string) => `Could not delete “${name}”. Nothing was deleted. Try again.`,
})

/**
 * Whether the Delete action is offered for an entry the user could open.
 *
 * The server is the authority (Update or above, ADR-003 §6.2) and a 403 is
 * always handled. The API does not return the caller's effective level on a
 * resource, and V1 has no sharing (no `/permissions` route): every entry a user
 * can open is one they own, i.e. Owner, above Update. So an entry that loaded
 * is deletable. When sharing lands, this is the one place to read the level
 * the server exposes.
 */
export function canDeleteResource(resource: { id: string } | null | undefined): boolean {
  return resource != null
}

/** Send the DELETE for `id`. */
export function deleteResource(
  client: { delete(path: string): Promise<unknown> },
  id: string,
): Promise<unknown> {
  return client.delete(resourcePath(id))
}

/** The fixed text for a failed delete of `name`. */
export function describeDeleteError(error: unknown, name: string): string {
  if (error instanceof ApiError && error.kind === 'http') {
    const status = error.httpStatus
    if (status === 403) return DELETE_MESSAGES.forbidden(name)
    if (status === 404) return DELETE_MESSAGES.gone(name)
    if (status > 0 && status < 500) return DELETE_MESSAGES.failed(name)
  }
  // No reply, a malformed reply, a 5xx or an unexpected throw: the server may
  // have deleted it. Retrying is safe (a second delete answers 404).
  return DELETE_MESSAGES.unconfirmed(name)
}

function withoutId(data: unknown, id: string): unknown {
  if (!data || typeof data !== 'object') return data
  const list = data as Partial<ListPagesResult<{ id?: unknown }>>
  if (!Array.isArray(list.items)) return data
  const items = list.items.filter((row) => row?.id !== id)
  return items.length === list.items.length ? data : { ...list, items }
}

/**
 * Remove a deleted entry from the cache now, then refetch the lists. Never
 * rejects: a failed refetch is shown by the screens' own error states.
 */
export async function forgetDeletedResource(queryClient: QueryClient, id: string): Promise<void> {
  queryClient.setQueriesData({ queryKey: ['resources'] }, (data: unknown) => withoutId(data, id))
  // The entry's own reads (detail window, edit form) are marked stale but not
  // refetched now: the screen that confirmed the delete may still be mounted
  // for a moment, and re-reading a deleted entry would only fetch a 404. Any
  // later visit re-reads it and shows "not found".
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['resource-metadata', id], refetchType: 'none' }),
    queryClient.invalidateQueries({
      queryKey: ['resource-form', 'resource', id],
      refetchType: 'none',
    }),
  ])
  try {
    await queryClient.invalidateQueries({ queryKey: ['resources'] })
  } catch {
    // Shown by the list's own error state.
  }
}
