/**
 * Bounded-concurrency create loop for the browser import (ADR-014 §6), t_810a63ad.
 *
 * Pure module: the caller passes the create function. Rules it keeps:
 * - at most `concurrency` (default 4) creates in flight;
 * - a failed item is recorded with its HTTP status only (null when there is
 *   none: network error, lost reply) and the loop goes on: a partial failure
 *   never loses what was already created;
 * - `shouldContinue()` is read before each new start: once it returns false
 *   (cancel, lock, the page left), no further item starts; the items already in
 *   flight are awaited and the result says `stopped`;
 * - it never logs and never puts an error message in its results: an API error
 *   text could echo request data.
 */

import { ApiError } from '../api/errors'

/** The HTTP import limit of ADR-014 §6. */
export const IMPORT_CONCURRENCY = 4

export type ItemOutcome = { state: 'created' } | { state: 'failed'; status: number | null }

export interface RunOptions<T> {
  concurrency?: number
  shouldContinue?: () => boolean
  /** Called once per item that was started, when it settles. */
  onSettled?: (item: T, outcome: ItemOutcome) => void
}

export interface RunResult {
  /** True when `shouldContinue()` stopped the loop before every item was started. */
  stopped: boolean
  /** Items never started (after a stop). */
  notStarted: number
}

/** HTTP status of a failed create, or null when the request got no HTTP answer. */
export function failureStatus(error: unknown): number | null {
  if (error instanceof ApiError && error.httpStatus > 0) return error.httpStatus
  return null
}

export async function runBounded<T>(
  items: readonly T[],
  create: (item: T) => Promise<unknown>,
  { concurrency = IMPORT_CONCURRENCY, shouldContinue = () => true, onSettled }: RunOptions<T> = {},
): Promise<RunResult> {
  let next = 0
  let stopped = false

  const lane = async () => {
    while (next < items.length) {
      if (!shouldContinue()) {
        stopped = true
        return
      }
      const item = items[next]
      next += 1
      let outcome: ItemOutcome
      try {
        await create(item)
        outcome = { state: 'created' }
      } catch (error) {
        outcome = { state: 'failed', status: failureStatus(error) }
      }
      onSettled?.(item, outcome)
    }
  }

  const lanes = Math.max(1, Math.min(concurrency, items.length))
  await Promise.all(Array.from({ length: lanes }, lane))
  return { stopped, notStarted: items.length - next }
}
