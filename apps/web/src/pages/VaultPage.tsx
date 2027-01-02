import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useSession } from '../auth/SessionProvider'
import { useThemeStore } from '../stores/themeStore'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { useSessionRequest } from '../auth/useSessionRequest'
import ResourceDetailModal from '../components/ResourceDetailModal'
import SaveNotices from '../components/SaveNotices'
import ImportStoppedNotice from '../components/ImportStoppedNotice'
import TopbarPortal from '../components/layout/TopbarPortal'
import { PlusIcon, SearchIcon } from '../components/layout/icons'
import VaultTable, { LOADING_LABEL, UNKNOWN_TAG, type NameOf, type ResourceRow } from './VaultTable'
import { overlayRow, useResourceSaveStore } from '../stores/resourceSaveStore'
import { listAll, listAllPages } from '../api/resources'
import {
  TAG_FILTER_PARAM,
  parseTagFilter,
  resourceListPath,
  useAllTagsQuery,
} from '../hooks/useTags'
import './VaultPage.css'

/** Debounce delay (ms) for the search bar (FE-003c) — long enough to
 *  collapse fast typing into one request, short enough to still feel
 *  responsive. */
const SEARCH_DEBOUNCE_MS = 300

export type { ResourceRow } from './VaultTable'
export { vaultColumns } from './vaultColumns'

interface NamedItem {
  id: string
  name: string
}

/**
 * id → name lookup for a list endpoint, fetched (every page) only when a row
 * needs it. `staleTime: 0` re-reads it on each visit to /vault, so a folder or
 * tag renamed on its own screen shows its new name here.
 */
function useNameLookup(path: '/folders' | '/tags', needed: boolean, enabled: boolean) {
  const sessionRequest = useSessionRequest()
  const query = useQuery({
    queryKey: ['vault-lookup', path],
    queryFn: () => sessionRequest((client) => listAll<NamedItem>(client, path)),
    enabled: enabled && needed,
    staleTime: 0,
    refetchInterval: false,
  })
  const names = useMemo(
    () => new Map((query.data ?? []).map((item) => [item.id, item.name])),
    [query.data],
  )
  // A fetch is in flight: the first load (isPending) or a background refetch
  // over cached data (isFetching) — e.g. the staleTime-0 re-read on a return
  // visit, which may bring a folder/tag created since. "Unknown …" is kept for
  // an id that is still unnamed once no fetch is running (failed or absent).
  const loading = query.isPending || query.isFetching
  /** The name of `id`, or the label to show while it cannot be named. */
  const nameOf = useCallback<NameOf>(
    (id, unknown) => {
      const name = names.get(id)
      if (name !== undefined) return { text: name, known: true }
      return { text: loading ? LOADING_LABEL : unknown, known: false }
    },
    [names, loading],
  )
  return { nameOf, isPending: query.isPending }
}

export default function VaultPage() {
  const { accessToken } = useSession()
  // 401 → session refresh → retry once; a refused refresh ends at /login.
  const sessionRequest = useSessionRequest()
  const theme = useThemeStore((s) => s.theme)

  const [searchInput, setSearchInput] = useState('')
  const debouncedSearch = useDebouncedValue(searchInput, SEARCH_DEBOUNCE_MS)
  const trimmedSearch = debouncedSearch.trim()
  const searchInputRef = useRef<HTMLInputElement>(null)

  // Tag filter (t_d52ceca9): `/vault?tag=<id>`, set by the sidebar TagsList.
  // It lives in the URL, not in this component, so the shell's sidebar sees the
  // same value; changing it keeps this page mounted, hence the search term.
  const [searchParams, setSearchParams] = useSearchParams()
  const activeTagId = parseTagFilter(searchParams.get(TAG_FILTER_PARAM))
  const { data: allTags, isPending: allTagsPending } = useAllTagsQuery({
    enabled: activeTagId !== null,
  })
  const activeTagName = useMemo(() => {
    if (activeTagId === null) return null
    const tag = allTags?.find((t) => t.id === activeTagId)
    if (tag) return tag.name
    return allTagsPending ? LOADING_LABEL : UNKNOWN_TAG
  }, [activeTagId, allTags, allTagsPending])

  const listQueryKey = activeTagId
    ? ['resources', trimmedSearch, { tag: activeTagId }]
    : ['resources', trimmedSearch]

  const {
    data: listed,
    isLoading,
    isFetching,
    isPlaceholderData,
    error,
    refetch,
  } = useQuery({
    // Keying on the debounced term (not the raw input) means the query
    // only re-runs once typing settles, not on every keystroke. The
    // unfiltered key stays ['resources', term] (shared with the Tags screen).
    queryKey: listQueryKey,
    queryFn: () => {
      // `search` is a virtual filter field the API resolves as a
      // case-insensitive substring match across name/username/uri
      // (BE-003h); `filter[tag]` keeps the resources carrying that tag
      // (t_6c134a63). The API ANDs the two.
      const path = resourceListPath(trimmedSearch, activeTagId)
      // t_fc019d5c: GET /resources is paginated (default 20 per page, no
      // total in the body), so every page is read — one page only would
      // silently drop the rest of the vault.
      return sessionRequest((client) => listAllPages<ResourceRow>(client, path))
    },
    enabled: accessToken !== null,
    refetchInterval: false,
    // Keep showing the previous result set while a new search term's
    // query is in flight, instead of unmounting the whole page into the
    // loading state on every search — which would also drop focus from
    // the search input mid-type.
    placeholderData: keepPreviousData,
  })
  const resources = useMemo(() => listed?.items ?? [], [listed])
  /** False when the read stopped at its page cap: more rows may exist. */
  const listComplete = listed?.complete ?? true

  // Which list the table shows (t_87e6d6ca): the query key of the shown rows,
  // not of the request — while a new term/tag loads, the previous rows stay
  // (placeholder). When it changes, the table body is replaced as a whole:
  // one DOM removal instead of one per row (1 000 → 3 rows on a search).
  const requestedListKey = JSON.stringify(listQueryKey)
  const [shownListKey, setShownListKey] = useState(requestedListKey)
  const listKey = isPlaceholderData ? shownListKey : requestedListKey
  if (listKey !== shownListKey) setShownListKey(listKey)

  // FE-003i: pending optimistic edits are shown on top of the server rows.
  const pending = useResourceSaveStore((s) => s.pending)
  const overlaid = useMemo(
    () => resources.map((resource) => overlayRow(resource, pending)),
    [resources, pending],
  )

  // Folder and tag names: GET /resources carries ids only (ADR-004), so they
  // are looked up — and only when some row has a folder / a tag.
  const enabled = accessToken !== null
  const folderLookup = useNameLookup(
    '/folders',
    overlaid.some((r) => r.folderId),
    enabled,
  )
  const tagLookup = useNameLookup(
    '/tags',
    overlaid.some((r) => (r.tagIds?.length ?? 0) > 0),
    enabled,
  )

  const { nameOf: folderName } = folderLookup
  const { nameOf: tagName, isPending: tagsPending } = tagLookup

  const handleRefresh = useCallback(() => {
    refetch().catch(() => {})
  }, [refetch])

  const handleClearSearch = useCallback(() => {
    setSearchInput('')
  }, [])

  const handleClearTag = useCallback(() => {
    setSearchParams((params) => {
      const next = new URLSearchParams(params)
      next.delete(TAG_FILTER_PARAM)
      return next
    })
    // The button is gone once the filter is cleared: keep focus in the
    // filter area instead of dropping it to the document body.
    searchInputRef.current?.focus()
  }, [setSearchParams])

  // Resource detail modal (FE-003d): id of the open resource, null when closed.
  const [detailId, setDetailId] = useState<string | null>(null)
  const handleCloseDetail = useCallback(() => {
    setDetailId(null)
  }, [])

  // Deleted from the detail window (t_21e1cd4b): the row that opened it is
  // gone, so the focus goes to the page heading rather than the body.
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [focusHeading, setFocusHeading] = useState(false)
  const handleDeleted = useCallback(() => {
    setDetailId(null)
    setFocusHeading(true)
  }, [])
  useEffect(() => {
    if (!focusHeading) return
    setFocusHeading(false)
    headingRef.current?.focus()
  }, [focusHeading])

  // "“X” was deleted." (t_21e1cd4b), queued in the store by the detail window
  // or the edit form. Copied into the live region AFTER it is on the page:
  // text already present when a live region appears is not announced.
  const announcement = useResourceSaveStore((s) => s.announcement)
  const [status, setStatus] = useState('')
  useEffect(() => {
    if (announcement === null) return
    setStatus(announcement)
    useResourceSaveStore.getState().clearAnnouncement()
  }, [announcement])
  const statusRegion = (
    <div className="vault-status" role="status" aria-live="polite">
      {status ? <p className="vault-status__message">{status}</p> : null}
    </div>
  )

  const isSearching = trimmedSearch.length > 0

  const searchBar = (
    // In the shell this sits in the topbar (TopbarPortal); on its own, in place.
    <TopbarPortal>
      <div className="vault-search">
        <label htmlFor="vault-search-input" className="visually-hidden">
          Search
        </label>
        <span className="vault-search__icon">
          <SearchIcon />
        </span>
        <input
          id="vault-search-input"
          ref={searchInputRef}
          type="search"
          className="input vault-search-input"
          placeholder="Search by name, username, or URI"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
        />
        {searchInput ? (
          <button
            type="button"
            className="btn btn--ghost btn--sm vault-search-clear"
            onClick={handleClearSearch}
            aria-label="Clear search"
          >
            Clear
          </button>
        ) : null}
      </div>
    </TopbarPortal>
  )

  // The active tag filter: visible, and clearable here as well as from the
  // sidebar (a second click on the highlighted tag).
  const tagFilter =
    activeTagName !== null ? (
      <div className="vault-tag-filter" role="group" aria-label="Active tag filter">
        <span className="vault-tag-filter-label">
          Tag: <span className="vault-tag-filter-name">{activeTagName}</span>
        </span>
        <button
          type="button"
          className="btn btn--sm vault-tag-filter-clear"
          onClick={handleClearTag}
        >
          Clear tag filter
        </button>
      </div>
    ) : null

  /** " tagged “X”" / " matching “y”" suffixes describing the active filters. */
  const filterSuffix = `${activeTagName !== null ? ` tagged “${activeTagName}”` : ''}${
    isSearching ? ` matching “${trimmedSearch}”` : ''
  }`

  // The very first load (no cached data of any kind yet) still shows the
  // full blocking loading state — there's nothing useful to search yet.
  if (isLoading) {
    return (
      <div className="vault-page" data-theme={theme}>
        <h1 className="vault-heading">Vault</h1>
        <div className="vault-loading" role="status" aria-live="polite">
          Loading resources…
        </div>
        {statusRegion}
      </div>
    )
  }

  if (error) {
    return (
      <div className="vault-page" data-theme={theme}>
        <h1 className="vault-heading">Vault</h1>
        {searchBar}
        {tagFilter}
        <SaveNotices />
        <ImportStoppedNotice />
        {statusRegion}
        <div className="vault-error" role="alert" aria-live="assertive">
          <p>Failed to load resources.</p>
          <button type="button" className="btn vault-error-refresh" onClick={handleRefresh}>
            Retry
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="vault-page" data-theme={theme}>
      <h1 className="vault-heading" ref={headingRef} tabIndex={-1}>
        Vault
      </h1>

      {searchBar}

      {tagFilter}

      <SaveNotices />
      <ImportStoppedNotice />

      {statusRegion}

      <div className="vault-toolbar">
        <span className="vault-count" aria-live="polite">
          {isFetching ? (
            'Searching…'
          ) : (
            <>
              {overlaid.length}
              {listComplete ? '' : '+'} resource{overlaid.length !== 1 ? 's' : ''}
              {filterSuffix}
            </>
          )}
        </span>
        <Link to="/resources/new" className="btn btn--primary vault-new-link">
          <PlusIcon />
          New resource
        </Link>
        <button
          type="button"
          className="btn vault-refresh-button"
          onClick={handleRefresh}
          aria-label="Refresh resource list"
        >
          Refresh
        </button>
      </div>

      {listComplete ? null : (
        <p className="vault-truncated" role="status">
          Showing the first {overlaid.length} resources. More may exist: use the search to narrow
          the list.
        </p>
      )}

      {overlaid.length === 0 ? (
        <p className="vault-empty">
          {activeTagName !== null
            ? `No resources${filterSuffix}.`
            : isSearching
              ? `No resources match “${trimmedSearch}”.`
              : 'No resources yet.'}
        </p>
      ) : (
        <VaultTable
          listKey={listKey}
          rows={overlaid}
          folderName={folderName}
          tagName={tagName}
          tagsPending={tagsPending}
          onView={setDetailId}
        />
      )}

      {detailId !== null ? (
        <ResourceDetailModal
          resourceId={detailId}
          onClose={handleCloseDetail}
          onDeleted={handleDeleted}
        />
      ) : null}
    </div>
  )
}
