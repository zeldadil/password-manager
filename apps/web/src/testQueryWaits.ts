import { notifyManager, type QueryClient, type QueryKey } from '@tanstack/react-query'

/**
 * Test-only waits on the TanStack Query cache (t_a8ece031, t_1f3c6a62).
 *
 * They are driven by query-cache events, not by a clock: a slow or loaded
 * runner only makes them resolve later, never wrong, and they have no polling
 * budget to run out of (unlike `findBy*`, 1 s by default). The resolve goes
 * through notifyManager, so it runs after the batched observer callbacks that
 * hand the settled result to React (useQuery subscribes via batchCalls).
 *
 * Where to await them: inside `act()` when every render the query needs has
 * already happened (`await act(() => whenQueriesSettled(queryClient))`, the
 * Tags screen tests). When React still has to render something first, e.g. a
 * debounced search term that creates the query, use RTL's
 * `getConfig().asyncWrapper(...)` instead (VaultPage.pagination.test.tsx):
 * inside an act() scope React holds that render until the scope ends.
 *
 * Imported by test files only.
 */

/** Resolves once no query is fetching. */
export function whenQueriesSettled(queryClient: QueryClient): Promise<void> {
  return whenCache(queryClient, () => queryClient.isFetching() === 0)
}

/**
 * Resolves once the query under exactly `queryKey` exists and has finished a
 * fetch (success or error), even if it has not started yet — e.g. a query
 * keyed on a debounced search term. An error also resolves, so the test's
 * own assertion reports it instead of a bare timeout.
 */
export function whenQuerySettled(queryClient: QueryClient, queryKey: QueryKey): Promise<void> {
  return whenCache(queryClient, () => {
    const state = queryClient.getQueryState(queryKey)
    return state !== undefined && state.status !== 'pending' && state.fetchStatus === 'idle'
  })
}

function whenCache(queryClient: QueryClient, done: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    if (done()) return notifyManager.schedule(resolve)
    const unsubscribe = queryClient.getQueryCache().subscribe(() => {
      if (!done()) return
      unsubscribe()
      notifyManager.schedule(resolve)
    })
  })
}
