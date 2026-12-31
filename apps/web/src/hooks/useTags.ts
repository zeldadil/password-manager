/** @fileoverview Tag list + vault tag filter (t_d52ceca9).
 *
 * The sidebar TagsList shows every tag of the vault (all pages of GET /tags)
 * and a click filters the vault by that tag. The active filter lives in the
 * /vault URL (`/vault?tag=<id>`), so the sidebar (in the shell) and VaultPage
 * (in the outlet) read the same value, the back button undoes a filter, and
 * VaultPage's own search state is kept when the tag changes (the route element
 * stays mounted). A tag id is opaque, non-secret metadata (AR-2).
 *
 * Cache: `['tags', 'all']` sits under the Tags screen's `['tags']` prefix, so
 * the Tags screen's create / delete invalidations refresh the sidebar too.
 */

import { useQuery } from '@tanstack/react-query'
import { useSession } from '../auth/SessionProvider'
import { useSessionRequest } from '../auth/useSessionRequest'
import { listAll } from '../api/resources'
import type { Tag } from '../api/tags'

/** Every tag of the vault (sidebar + the vault's active-filter label). */
export const ALL_TAGS_QUERY_KEY = ['tags', 'all'] as const

/** The /vault search param that carries the active tag filter. */
export const TAG_FILTER_PARAM = 'tag'

/** The only form the API accepts for `filter[tag]` (t_6c134a63): else a 400. */
const UUID_V4_CANONICAL = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/**
 * The tag id of a `?tag=` value, or null when there is none or it is not a
 * tag id (a hand-edited URL): such a value is ignored rather than sent, which
 * would only earn a 400 and an error screen.
 */
export function parseTagFilter(value: string | null | undefined): string | null {
  return typeof value === 'string' && UUID_V4_CANONICAL.test(value) ? value : null
}

/** Where a click on a sidebar tag leads: the vault filtered by it, or unfiltered. */
export function vaultTagFilterPath(tagId: string | null): string {
  return tagId === null ? '/vault' : `/vault?${TAG_FILTER_PARAM}=${encodeURIComponent(tagId)}`
}

/** GET /resources path for a search term and a tag filter (each optional, ANDed by the API). */
export function resourceListPath(search: string, tagId: string | null): string {
  const filters: string[] = []
  if (search) filters.push(`filter[search]=${encodeURIComponent(search)}`)
  if (tagId) filters.push(`filter[tag]=${encodeURIComponent(tagId)}`)
  return filters.length > 0 ? `/resources?${filters.join('&')}` : '/resources'
}

/**
 * Every tag of the vault, on the app's cache policy (the shell reads it on
 * each screen; a remount within the stale time sends no request).
 */
export function useAllTagsQuery({ enabled = true }: { enabled?: boolean } = {}) {
  const { accessToken } = useSession()
  const sessionRequest = useSessionRequest()
  return useQuery<Tag[]>({
    queryKey: ALL_TAGS_QUERY_KEY,
    queryFn: () => sessionRequest((client) => listAll<Tag>(client, '/tags')),
    enabled: enabled && accessToken !== null,
    refetchInterval: false,
  })
}
