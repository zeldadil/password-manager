import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/errors'
import { failureStatus, IMPORT_CONCURRENCY, runBounded, type ItemOutcome } from './importRunner'

function deferred() {
  let resolve!: () => void
  let reject!: (e: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

function httpError(status: number) {
  return new ApiError({ message: `status ${status}`, kind: 'http', httpStatus: status })
}

describe('runBounded', () => {
  it('keeps at most 4 creates in flight (ADR-014 §6) and starts the next one as one settles', async () => {
    expect(IMPORT_CONCURRENCY).toBe(4)
    const pending = new Map<number, ReturnType<typeof deferred>>()
    let inFlight = 0
    let peak = 0
    const items = Array.from({ length: 10 }, (_, i) => i)
    const done = runBounded(items, (i) => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      const d = deferred()
      pending.set(i, d)
      return d.promise.finally(() => {
        inFlight -= 1
      })
    })
    await tick()
    expect([...pending.keys()]).toEqual([0, 1, 2, 3])
    pending.get(2)!.resolve()
    await tick()
    expect([...pending.keys()]).toEqual([0, 1, 2, 3, 4])
    for (let round = 0; round < 10; round++) {
      for (const d of pending.values()) d.resolve()
      await tick()
    }
    await expect(done).resolves.toEqual({ stopped: false, notStarted: 0 })
    expect(peak).toBe(4)
    expect(pending.size).toBe(10)
  })

  it('records a failure with its HTTP status only and goes on with the other items', async () => {
    const outcomes: Array<[number, ItemOutcome]> = []
    const result = await runBounded(
      [1, 2, 3, 4, 5],
      async (i) => {
        if (i === 2) throw httpError(500)
        if (i === 4) throw new TypeError('Failed to fetch')
      },
      { onSettled: (i, o) => outcomes.push([i, o]) },
    )
    expect(result).toEqual({ stopped: false, notStarted: 0 })
    expect(new Map(outcomes)).toEqual(
      new Map<number, ItemOutcome>([
        [1, { state: 'created' }],
        [2, { state: 'failed', status: 500 }],
        [3, { state: 'created' }],
        [4, { state: 'failed', status: null }],
        [5, { state: 'created' }],
      ]),
    )
  })

  it('starts nothing more once shouldContinue() is false, and awaits the items in flight', async () => {
    const started: number[] = []
    const gates = new Map<number, ReturnType<typeof deferred>>()
    let go = true
    const settled = vi.fn()
    const done = runBounded(
      Array.from({ length: 9 }, (_, i) => i),
      (i) => {
        started.push(i)
        const d = deferred()
        gates.set(i, d)
        return d.promise
      },
      { shouldContinue: () => go, onSettled: settled },
    )
    await tick()
    expect(started).toEqual([0, 1, 2, 3])
    go = false
    for (const d of gates.values()) d.resolve()
    await expect(done).resolves.toEqual({ stopped: true, notStarted: 5 })
    expect(started).toEqual([0, 1, 2, 3])
    expect(settled).toHaveBeenCalledTimes(4)
  })

  it('sees a stop requested during a create before starting the next item; a full run is not stopped', async () => {
    let go = true
    const result = await runBounded(
      [1, 2],
      async () => {
        go = false
      },
      { shouldContinue: () => go, concurrency: 1 },
    )
    expect(result).toEqual({ stopped: true, notStarted: 1 })
    const all = await runBounded([1], async () => {}, { shouldContinue: () => true })
    expect(all).toEqual({ stopped: false, notStarted: 0 })
  })

  it('handles an empty list', async () => {
    await expect(runBounded([], async () => {})).resolves.toEqual({ stopped: false, notStarted: 0 })
  })
})

describe('failureStatus', () => {
  it('is the HTTP status of an API error, null without an HTTP answer', () => {
    expect(failureStatus(httpError(503))).toBe(503)
    expect(failureStatus(new ApiError({ message: 'x', kind: 'network' }))).toBeNull()
    expect(failureStatus(new Error('boom'))).toBeNull()
    expect(failureStatus('nope')).toBeNull()
  })
})
