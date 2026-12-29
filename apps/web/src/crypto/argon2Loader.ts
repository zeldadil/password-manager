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
 * A hook that is already installed is left alone. Under Vitest the Node setup
 * file (`packages/crypto/tests/setup/argon2-browser-node.ts`) installs its own
 * `loadArgon2WasmModule`, and lib/argon2.js takes its Node path there.
 */

import argon2WasmUrl from 'argon2-browser/dist/argon2.wasm?url'
import argon2GlueUrl from 'argon2-browser/dist/argon2.js?url'

export interface Argon2Hooks {
  loadArgon2WasmBinary?: () => Promise<Uint8Array>
  loadArgon2WasmModule?: () => Promise<unknown>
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
      const res = await deps.fetch(ARGON2_ASSET_URLS.wasm)
      if (!res.ok) throw new Error('argon2: failed to load the WASM binary')
      return new Uint8Array(await res.arrayBuffer())
    }
  }

  if (!target.loadArgon2WasmModule) {
    let loading: Promise<unknown> | null = null
    target.loadArgon2WasmModule = () => {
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
          reject(new Error('argon2: failed to load the WASM module'))
        }
        deps.document.head.appendChild(script)
      })
      return loading
    }
  }
}
