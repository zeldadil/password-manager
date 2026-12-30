/**
 * Unit tests for the Argon2id failure signal + guard (t_3e3fbc0f).
 *
 * argon2-browser never rejects when its WASM module cannot be prepared; the
 * guard must turn a reported failure, or a derivation that does not settle
 * within the bound, into a rejection — and must not cut a working one short.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ARGON2_GUARD_TIMEOUT_MS,
  Argon2UnavailableError,
  guardArgon2,
  isArgon2Unavailable,
  reportArgon2Unavailable,
  resetArgon2ReadinessForTests,
} from './argon2Readiness'
import { never } from './testArgon2Failure'

afterEach(() => {
  vi.useRealTimers()
  resetArgon2ReadinessForTests()
})

describe('guardArgon2', () => {
  it('resolves with the work result and leaves no failure behind', async () => {
    await expect(guardArgon2(async () => 'derived')).resolves.toBe('derived')
    expect(isArgon2Unavailable()).toBe(false)
  })

  it('passes a rejection of the work through unchanged', async () => {
    const error = new Error('derivation failed')
    await expect(guardArgon2(async () => Promise.reject(error))).rejects.toBe(error)
  })

  it('rejects a pending derivation as soon as a failure is reported', async () => {
    const guarded = guardArgon2(() => never())
    reportArgon2Unavailable()
    await expect(guarded).rejects.toBeInstanceOf(Argon2UnavailableError)
  })

  it('rejects every pending derivation on one report', async () => {
    const a = guardArgon2(() => never())
    const b = guardArgon2(() => never())
    reportArgon2Unavailable()
    await expect(a).rejects.toBeInstanceOf(Argon2UnavailableError)
    await expect(b).rejects.toBeInstanceOf(Argon2UnavailableError)
  })

  it('is sticky: after a report, later calls reject without starting the work', async () => {
    reportArgon2Unavailable()
    const work = vi.fn(async () => 'derived')
    await expect(guardArgon2(work)).rejects.toBeInstanceOf(Argon2UnavailableError)
    expect(work).not.toHaveBeenCalled()
    expect(isArgon2Unavailable()).toBe(true)
  })

  it('rejects a derivation that never settles once the bound elapses', async () => {
    vi.useFakeTimers()
    const guarded = guardArgon2(() => never())
    const outcome = guarded.then(
      () => 'resolved',
      (error: unknown) => error,
    )
    await vi.advanceTimersByTimeAsync(ARGON2_GUARD_TIMEOUT_MS - 1)
    let settled = false
    void outcome.then(() => {
      settled = true
    })
    await Promise.resolve()
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await outcome).toBeInstanceOf(Argon2UnavailableError)
  })

  it('does not make a timeout sticky: the next attempt runs', async () => {
    vi.useFakeTimers()
    const first = guardArgon2(() => never(), { timeoutMs: 10 })
    const firstOutcome = first.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(10)
    expect(await firstOutcome).toBeInstanceOf(Argon2UnavailableError)
    expect(isArgon2Unavailable()).toBe(false)
    await expect(guardArgon2(async () => 'derived', { timeoutMs: 10 })).resolves.toBe('derived')
  })

  it('hands a result that arrives after the timeout to onLateResult, never to the caller', async () => {
    vi.useFakeTimers()
    let deliver!: (value: Uint8Array) => void
    const late = new Promise<Uint8Array>((resolve) => {
      deliver = resolve
    })
    const onLateResult = vi.fn((bytes: Uint8Array) => bytes.fill(0))
    const guarded = guardArgon2(() => late, { timeoutMs: 10, onLateResult })
    const outcome = guarded.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(10)
    expect(await outcome).toBeInstanceOf(Argon2UnavailableError)

    const bytes = new Uint8Array(4).fill(7)
    deliver(bytes)
    await vi.advanceTimersByTimeAsync(0)
    expect(onLateResult).toHaveBeenCalledWith(bytes)
    expect(Array.from(bytes)).toEqual([0, 0, 0, 0])
  })

  it('clears its timer once the work settles (no late rejection, no pending timer)', async () => {
    vi.useFakeTimers()
    await expect(guardArgon2(async () => 'derived')).resolves.toBe('derived')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects when the work throws synchronously', async () => {
    const error = new TypeError('bad input')
    await expect(
      guardArgon2(() => {
        throw error
      }),
    ).rejects.toBe(error)
  })
})
