/**
 * Test-only helpers: reproduce argon2-browser's behaviour when its WASM module
 * cannot be prepared (t_3e3fbc0f). Production code never imports this file.
 *
 * What the real library does (argon2-browser 1.18.0, lib/argon2.js + the
 * Emscripten glue dist/argon2.js) when WebAssembly compilation is refused, e.g.
 * by a CSP without 'wasm-unsafe-eval':
 *   1. lib/argon2.js sets `self.Module = { wasmBinary, postRun }` and calls the
 *      `loadArgon2WasmModule()` hook (our loader injects the glue script);
 *   2. the glue's `WebAssembly.instantiate` rejects with a CompileError, the
 *      glue logs "failed to asynchronously prepare wasm: CompileError …" and
 *      calls `abort()`, which calls `Module.onAbort(what)` first;
 *   3. `postRun` never runs, so the promise `argon2.hash()` returned never
 *      settles.
 *
 * `wasmCompileFailure()` performs steps 1–3 against the shipped loader on a
 * private target object, so a mocked `deriveClientKeys` can stand in for the
 * real derivation in jsdom (where the library takes its Node path).
 */

import { installArgon2BrowserLoader, ARGON2_ASSET_URLS, type Argon2Hooks } from './argon2Loader'

/** A promise that never settles, like `argon2.hash()` after a failed module start-up. */
export function never<T>(): Promise<T> {
  return new Promise<T>(() => {})
}

/**
 * Steps 1–3 above. Returns the never-settling derivation promise; the abort is
 * delivered on a later macrotask, as the real compile failure is.
 */
export function wasmCompileFailure<T>(): Promise<T> {
  const target: Argon2Hooks = { Module: {} }
  installArgon2BrowserLoader(target, { fetch: () => never(), document })
  void target.loadArgon2WasmModule!().catch(() => undefined)
  const glue = document.head.querySelector(`script[src="${ARGON2_ASSET_URLS.glue}"]`)
  setTimeout(() => {
    glue?.dispatchEvent(new Event('load'))
    glue?.remove()
    target.Module!.onAbort?.('CompileError: WebAssembly.instantiate(): refused to compile')
  }, 0)
  return never<T>()
}
