/** @fileoverview Failure signal + guard for the argon2-browser WASM module (t_3e3fbc0f).
 *
 * argon2-browser (pinned, ADR-009) never rejects when its WASM module cannot be
 * prepared. lib/argon2.js wraps the Emscripten start-up in a promise that only
 * has a `resolve` (called from `Module.postRun`), and it drops the promise
 * returned by `loadArgon2WasmModule()`. So when the module fails to compile (a
 * CSP without `'wasm-unsafe-eval'`, an old browser) or its glue script fails to
 * load, `argon2.hash()` stays pending forever, and the library caches that
 * pending promise: every later call hangs too. The forms then stay on
 * "Deriving your encryption key…" with every field disabled.
 *
 * This module turns that into a rejection the forms already handle:
 *
 *   - `reportArgon2Unavailable()` is called by the loader hooks
 *     (src/crypto/argon2Loader.ts) when the module is known to be unusable:
 *     Emscripten `Module.onAbort` (compile / instantiate failure), the glue
 *     script's `error` event, or a failed fetch of the `.wasm` binary. The state
 *     is STICKY for the page: the library has cached a promise that will never
 *     settle (or a rejected one), so only a reload can recover.
 *   - `guardArgon2(work)` runs one derivation and rejects with
 *     `Argon2UnavailableError` as soon as a failure is reported, or after
 *     `ARGON2_GUARD_TIMEOUT_MS` if the work has not settled by then (a failure
 *     mode nothing reports). The timeout is NOT sticky: a slow network may still
 *     deliver the module, and the next attempt then succeeds.
 *
 * Timing note: once the module is ready, Argon2id runs synchronously on the main
 * thread inside one task, and its result reaches the caller through microtasks.
 * A timer cannot fire during that task and runs only after those microtasks, so
 * the bound never cuts a derivation short; it only counts time spent fetching,
 * compiling and instantiating the module.
 *
 * No secret passes through this module. The error message is fixed.
 */

/** The Argon2id module could not be prepared in this page. */
export class Argon2UnavailableError extends Error {
  constructor() {
    super('argon2: the WASM module could not be prepared')
    this.name = 'Argon2UnavailableError'
  }
}

/**
 * Upper bound for one derivation to settle (module fetch + compile + start-up;
 * see the timing note above). The first derivation normally completes in a few
 * seconds.
 */
export const ARGON2_GUARD_TIMEOUT_MS = 30_000

let failure: Argon2UnavailableError | null = null
const waiters = new Set<(error: Argon2UnavailableError) => void>()

/** Record that the WASM module cannot be used in this page; rejects every pending guard. */
export function reportArgon2Unavailable(): void {
  if (failure) return
  failure = new Argon2UnavailableError()
  const pending = [...waiters]
  waiters.clear()
  for (const reject of pending) reject(failure)
}

/** True once a failure was reported: no derivation can succeed before a reload. */
export function isArgon2Unavailable(): boolean {
  return failure !== null
}

export interface GuardOptions<T> {
  /** Defaults to ARGON2_GUARD_TIMEOUT_MS. */
  timeoutMs?: number
  /**
   * Receives a result that arrives after the guard already rejected, so the
   * caller can wipe it (e.g. zero derived bytes). It is never returned.
   */
  onLateResult?: (value: T) => void
}

/**
 * Run `work` (one Argon2id-based derivation) and settle with it, unless the
 * module is reported unavailable or the bound elapses first. When a failure was
 * already reported, `work` is not started at all: the library would only hand
 * back its cached, never-settling promise.
 */
export function guardArgon2<T>(work: () => Promise<T>, options: GuardOptions<T> = {}): Promise<T> {
  if (failure) return Promise.reject(failure)
  const timeoutMs = options.timeoutMs ?? ARGON2_GUARD_TIMEOUT_MS

  return new Promise<T>((resolve, reject) => {
    let settled = false
    const finish = () => {
      settled = true
      clearTimeout(timer)
      waiters.delete(onFailure)
    }
    const onFailure = (error: Argon2UnavailableError) => {
      if (settled) return
      finish()
      reject(error)
    }
    const timer = setTimeout(() => onFailure(new Argon2UnavailableError()), timeoutMs)
    waiters.add(onFailure)

    let running: Promise<T>
    try {
      running = work()
    } catch (error) {
      finish()
      reject(error)
      return
    }
    running.then(
      (value) => {
        if (settled) {
          options.onLateResult?.(value)
          return
        }
        finish()
        resolve(value)
      },
      (error: unknown) => {
        if (settled) return
        finish()
        reject(error)
      },
    )
  })
}

/** Test-only: forget a reported failure (the real state lives for the page). */
export function resetArgon2ReadinessForTests(): void {
  failure = null
  waiters.clear()
}
