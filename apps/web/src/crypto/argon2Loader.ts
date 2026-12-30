/** @fileoverview Browser loader for the pinned argon2-browser WASM (FE-OPB-1, t_2d3834a5).
 *
 * `@password-manager/crypto/client` runs Argon2id through `argon2-browser`
 * (ADR-008 C §3, ADR-009). The library's package entry (lib/argon2.js) loads two
 * files of its own: the Emscripten glue `dist/argon2.js` and the binary
 * `dist/argon2.wasm`. Its default browser path fetches a hard-coded
 * `node_modules/...` URL, which does not exist in a Vite build. The library offers
 * two documented hooks for exactly this case, and this module installs them:
 *
 *   - `loadArgon2WasmBinary()` fetches the WASM bytes from the URL Vite emitted.
 *   - `loadArgon2WasmModule()` runs the Emscripten glue as a classic script. The
 *     glue reads `self.Module` (set by lib/argon2.js with the WASM bytes) and so
 *     never fetches anything itself.
 *
 * Both URLs point at the SAME pinned files the Playwright conformance spec checks
 * (`tests/e2e/argon2id-conformance.spec.ts`, "lib" build). No crypto is changed
 * here: this only decides where two static assets are loaded from.
 *
 * Failure reporting (t_3e3fbc0f): argon2-browser never rejects when its module
 * cannot be prepared (see ./argon2Readiness.ts), so these hooks report every
 * failure they can see: the `.wasm` fetch failing, the glue script failing to
 * load, and Emscripten's `Module.onAbort`, which the glue calls when compiling or
 * instantiating the WASM fails (e.g. a CSP without 'wasm-unsafe-eval').
 *
 * Readiness (t_7dda17d1): Emscripten's `Module.postRun` reports the module
 * running, so the guard's bound stops before the first hash runs and never
 * applies to a derivation.
 *
 * A hook that is already installed is left alone. Under Vitest the Node setup
 * file (`packages/crypto/tests/setup/argon2-browser-node.ts`) installs its own
 * `loadArgon2WasmModule`, and lib/argon2.js takes its Node path there.
 */

import argon2WasmUrl from 'argon2-browser/dist/argon2.wasm?url'
import argon2GlueUrl from 'argon2-browser/dist/argon2.js?url'
import { reportArgon2Ready, reportArgon2Unavailable } from './argon2Readiness'

/** The part of the Emscripten `Module` object lib/argon2.js puts on the global. */
export interface EmscriptenModuleConfig {
  onAbort?: (what: unknown) => void
  /** lib/argon2.js sets a function that resolves its pending module promise. */
  postRun?: () => void
}

export interface Argon2Hooks {
  loadArgon2WasmBinary?: () => Promise<Uint8Array>
  loadArgon2WasmModule?: () => Promise<unknown>
  /** Set by lib/argon2.js right before it calls `loadArgon2WasmModule()`. */
  Module?: EmscriptenModuleConfig
}

/**
 * Watch the Emscripten start-up: `onAbort` (WASM compile / instantiate failure)
 * rejects the derivation; `postRun` (module running) stops the guard's bound
 * before lib/argon2.js resumes the hash, so the derivation itself is never
 * timed out (t_7dda17d1). The glue reads both from this same object when it
 * runs, which is after this hook returns (it is loaded as an async script).
 */
function watchStartup(target: Argon2Hooks): void {
  const config = target.Module
  if (!config || typeof config !== 'object') return
  const previous = config.onAbort
  config.onAbort = (what) => {
    reportArgon2Unavailable()
    previous?.(what)
  }
  const libraryPostRun = config.postRun
  config.postRun = () => {
    reportArgon2Ready()
    libraryPostRun?.()
  }
}

export interface Argon2LoaderDeps {
  fetch: typeof globalThis.fetch
  document: Document
}

export const ARGON2_ASSET_URLS = Object.freeze({ wasm: argon2WasmUrl, glue: argon2GlueUrl })

/** Install the argon2-browser asset hooks on `target` (the page global by default). */
export function installArgon2BrowserLoader(
  target: Argon2Hooks = globalThis as Argon2Hooks,
  deps: Argon2LoaderDeps = {
    fetch: (...args) => globalThis.fetch(...args),
    document: globalThis.document,
  },
): void {
  if (!target.loadArgon2WasmBinary) {
    target.loadArgon2WasmBinary = async () => {
      try {
        const res = await deps.fetch(ARGON2_ASSET_URLS.wasm)
        if (!res.ok) throw new Error('argon2: failed to load the WASM binary')
        return new Uint8Array(await res.arrayBuffer())
      } catch (error) {
        // lib/argon2.js caches the rejected load: no later attempt can succeed.
        reportArgon2Unavailable()
        throw error
      }
    }
  }

  if (!target.loadArgon2WasmModule) {
    let loading: Promise<unknown> | null = null
    target.loadArgon2WasmModule = () => {
      watchStartup(target)
      // lib/argon2.js caches its module, so this runs once per page; the guard
      // also keeps a retry from injecting the script twice.
      loading ??= new Promise<unknown>((resolve, reject) => {
        const script = deps.document.createElement('script')
        script.src = ARGON2_ASSET_URLS.glue
        script.async = true
        script.onload = () => resolve(undefined)
        script.onerror = () => {
          loading = null
          script.remove()
          // lib/argon2.js ignores this rejection and keeps waiting for postRun.
          reportArgon2Unavailable()
          reject(new Error('argon2: failed to load the WASM module'))
        }
        deps.document.head.appendChild(script)
      })
      return loading
    }
  }
}
