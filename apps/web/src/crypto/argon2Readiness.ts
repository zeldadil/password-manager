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
 *   - `reportArgon2Ready()` is called when the module is running: by the
 *     loader from Emscripten's `Module.postRun` (just before lib/argon2.js
 *     resumes the pending hash), and by `guardArgon2` itself after any
 *     derivation that produced a result (the fallback when the loader hook is
 *     not ours, e.g. the Node test setup). Readiness is sticky for the page:
 *     lib/argon2.js keeps the started module for every later hash.
 *   - `guardArgon2(work)` runs one derivation and rejects with
 *     `Argon2UnavailableError` as soon as a failure is reported, or after
 *     `ARGON2_GUARD_TIMEOUT_MS` if the module is still not ready by then (a
 *     failure mode nothing reports). The timeout is NOT sticky: a slow network
 *     may still deliver the module, and the next attempt then succeeds.
 *
 * Timing note (t_7dda17d1, architect decision): the bound covers ONLY module
 * preparation (fetching, compiling, instantiating and starting the WASM), never
 * the derivation itself. It is not armed once the module is ready, and a
 * pending guard's bound is cleared the moment readiness is reported, so
 * Argon2id (64 MiB, t=3) and the WebCrypto HKDF/HMAC steps that follow run
 * unbounded, however slow the device. This matters: Argon2id blocks the main
 * thread, a timer that fell due meanwhile runs on the next task, and in Firefox
 * the WebCrypto steps resolve on later tasks, so an armed bound did cut warm
 * derivations short there (QA timing probe on t_3e3fbc0f, bound set to 300 ms).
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
 * Upper bound for the module to become ready (fetch + compile + start-up; see
 * the timing note above). It never applies to the derivation itself. Start-up
 * normally takes well under a second.
 */
export const ARGON2_GUARD_TIMEOUT_MS = 30_000

let failure: Argon2UnavailableError | null = null
let ready = false
const waiters = new Set<(error: Argon2UnavailableError) => void>()
/** Stops the bound of each pending guard; emptied when the module becomes ready. */
const boundStoppers = new Set<() => void>()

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

/**
 * Record that the WASM module is running. From now on no derivation is bounded
 * in time, and the bound of every pending guard is stopped. A reported failure
 * still rejects pending and later guards.
 */
export function reportArgon2Ready(): void {
  if (ready) return
  ready = true
  const stoppers = [...boundStoppers]
  boundStoppers.clear()
  for (const stop of stoppers) stop()
}

/** True once the module was seen running in this page. */
export function isArgon2Ready(): boolean {
  return ready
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
 * module is reported unavailable, or the bound elapses while the module is
 * still not ready. When a failure was already reported, `work` is not started
 * at all: the library would only hand back its cached, never-settling promise.
 */
export function guardArgon2<T>(work: () => Promise<T>, options: GuardOptions<T> = {}): Promise<T> {
  if (failure) return Promise.reject(failure)
  const timeoutMs = options.timeoutMs ?? ARGON2_GUARD_TIMEOUT_MS

  return new Promise<T>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const stopBound = () => {
      clearTimeout(timer)
      timer = undefined
      boundStoppers.delete(stopBound)
    }
    const finish = () => {
      settled = true
      stopBound()
      waiters.delete(onFailure)
    }
    const onFailure = (error: Argon2UnavailableError) => {
      if (settled) return
      finish()
      reject(error)
    }
    if (!ready) {
      timer = setTimeout(() => onFailure(new Argon2UnavailableError()), timeoutMs)
      boundStoppers.add(stopBound)
    }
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
        // A result proves the module runs (fallback when postRun is not hooked).
        reportArgon2Ready()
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

/** Test-only: forget a reported failure and readiness (the real state lives for the page). */
export function resetArgon2ReadinessForTests(): void {
  failure = null
  ready = false
  waiters.clear()
  boundStoppers.clear()
}
