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
  isArgon2Ready,
  isArgon2Unavailable,
  reportArgon2Ready,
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

const SHORT_BOUND_MS = 300
const LONGER_THAN_BOUND_MS = 450

/**
 * What one derivation looks like on a warm module (t_7dda17d1): Argon2id blocks
 * the main thread for `blockMs` inside the call, then the WebCrypto HKDF/HMAC
 * steps resolve on later tasks (Firefox, QA timing probe on t_3e3fbc0f). The whole run
 * outlasts the bound, so a bound that is still armed fires first.
 *
 * The continuation waits on a timer set just past the bound, not on a 0 ms
 * timer: under Node, a 0 ms timer set after the busy wait was seen to run
 * before the bound armed earlier in the same task (one of two such tests passed
 * on the unfixed guard), so the test would depend on timer ordering by luck.
 */
async function slowWarmDerivation(blockMs: number): Promise<string> {
  const end = performance.now() + blockMs
  while (performance.now() < end) {
    // busy: the thread is held like the synchronous Argon2id run
  }
  await new Promise((resolve) => setTimeout(resolve, SHORT_BOUND_MS + 1))
  return 'derived'
}

describe('guardArgon2 — the bound covers module preparation only (t_7dda17d1)', () => {
  it('once the module reported ready, a derivation longer than the bound succeeds', async () => {
    reportArgon2Ready()
    await expect(
      guardArgon2(() => slowWarmDerivation(LONGER_THAN_BOUND_MS), { timeoutMs: SHORT_BOUND_MS }),
    ).resolves.toBe('derived')
  })

  it('after a first successful derivation in the page, a derivation longer than the bound succeeds', async () => {
    await expect(guardArgon2(async () => 'first')).resolves.toBe('first')
    await expect(
      guardArgon2(() => slowWarmDerivation(LONGER_THAN_BOUND_MS), { timeoutMs: SHORT_BOUND_MS }),
    ).resolves.toBe('derived')
  })

  it('negative control: before the module is ready, the same derivation is still cut off', async () => {
    expect(isArgon2Ready()).toBe(false)
    await expect(
      guardArgon2(() => slowWarmDerivation(LONGER_THAN_BOUND_MS), { timeoutMs: SHORT_BOUND_MS }),
    ).rejects.toBeInstanceOf(Argon2UnavailableError)
  })

  it('stops the bound of a pending derivation when the module becomes ready during it', async () => {
    vi.useFakeTimers()
    let deliver!: (value: string) => void
    const work = new Promise<string>((resolve) => {
      deliver = resolve
    })
    const guarded = guardArgon2(() => work, { timeoutMs: SHORT_BOUND_MS })
    const outcome = guarded.catch((error: unknown) => error)

    await vi.advanceTimersByTimeAsync(SHORT_BOUND_MS - 100)
    reportArgon2Ready()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(SHORT_BOUND_MS * 10)

    deliver('derived')
    expect(await outcome).toBe('derived')
  })

  it('arms no timer at all once the module is ready', () => {
    vi.useFakeTimers()
    reportArgon2Ready()
    void guardArgon2(() => never())
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a result that arrives after a timeout marks the module ready for the next attempt', async () => {
    vi.useFakeTimers()
    let deliver!: (value: string) => void
    const late = new Promise<string>((resolve) => {
      deliver = resolve
    })
    const first = guardArgon2(() => late, { timeoutMs: 10, onLateResult: () => undefined })
    const firstOutcome = first.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(10)
    expect(await firstOutcome).toBeInstanceOf(Argon2UnavailableError)
    expect(isArgon2Ready()).toBe(false)

    deliver('late')
    await vi.advanceTimersByTimeAsync(0)
    expect(isArgon2Ready()).toBe(true)
  })

  it('a successful derivation marks the module ready', async () => {
    expect(isArgon2Ready()).toBe(false)
    await guardArgon2(async () => 'derived')
    expect(isArgon2Ready()).toBe(true)
  })

  it('a failed derivation does not mark the module ready', async () => {
    await expect(guardArgon2(async () => Promise.reject(new Error('x')))).rejects.toThrow('x')
    expect(isArgon2Ready()).toBe(false)
  })

  it('readiness never hides a reported failure', async () => {
    reportArgon2Ready()
    const pending = guardArgon2(() => never())
    reportArgon2Unavailable()
    await expect(pending).rejects.toBeInstanceOf(Argon2UnavailableError)
    await expect(guardArgon2(async () => 'derived')).rejects.toBeInstanceOf(Argon2UnavailableError)
  })

  it('resetArgon2ReadinessForTests forgets readiness', () => {
    reportArgon2Ready()
    resetArgon2ReadinessForTests()
    expect(isArgon2Ready()).toBe(false)
  })
})
