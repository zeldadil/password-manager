/**
 * Unit tests for the argon2-browser asset loader (FE-OPB-1, t_2d3834a5).
 *
 * The hooks only decide where the two pinned static assets come from; the
 * byte-for-byte conformance of the library itself is proven by the Playwright
 * spec tests/e2e/argon2id-conformance.spec.ts.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ARGON2_ASSET_URLS, installArgon2BrowserLoader, type Argon2Hooks } from './argon2Loader'
import { isArgon2Ready, isArgon2Unavailable, resetArgon2ReadinessForTests } from './argon2Readiness'

afterEach(() => {
  resetArgon2ReadinessForTests()
})

describe('installArgon2BrowserLoader — failure reporting (t_3e3fbc0f)', () => {
  it('reports the module unavailable when Emscripten aborts (WASM compile refused)', async () => {
    const previous = vi.fn()
    const target: Argon2Hooks = { Module: { onAbort: previous } }
    installArgon2BrowserLoader(target, { fetch: vi.fn(), document })

    const loading = target.loadArgon2WasmModule!()
    const script = document.head.querySelector(`script[src="${ARGON2_ASSET_URLS.glue}"]`)!
    script.dispatchEvent(new Event('load'))
    await loading
    script.remove()
    expect(isArgon2Unavailable()).toBe(false)

    target.Module!.onAbort!('CompileError: WebAssembly.instantiate(): refused to compile')
    expect(isArgon2Unavailable()).toBe(true)
    // An onAbort set before ours still runs.
    expect(previous).toHaveBeenCalledWith(
      'CompileError: WebAssembly.instantiate(): refused to compile',
    )
  })

  it('reports the module unavailable when the glue script fails to load', async () => {
    const target: Argon2Hooks = { Module: {} }
    installArgon2BrowserLoader(target, { fetch: vi.fn(), document })
    const attempt = target.loadArgon2WasmModule!()
    document.head
      .querySelector(`script[src="${ARGON2_ASSET_URLS.glue}"]`)!
      .dispatchEvent(new Event('error'))
    await expect(attempt).rejects.toThrow()
    expect(isArgon2Unavailable()).toBe(true)
  })

  it.each([
    ['answers 404', async () => new Response('', { status: 404 })],
    [
      'rejects (network)',
      async () => {
        throw new TypeError('Failed to fetch')
      },
    ],
  ])('reports the module unavailable when the WASM fetch %s', async (_label, fetchImpl) => {
    const target: Argon2Hooks = {}
    installArgon2BrowserLoader(target, { fetch: vi.fn(fetchImpl), document })
    await expect(target.loadArgon2WasmBinary!()).rejects.toThrow()
    expect(isArgon2Unavailable()).toBe(true)
  })

  it('reports the module ready when Emscripten calls postRun, before the library resumes (t_7dda17d1)', async () => {
    const readyWhenLibraryResumed: boolean[] = []
    const libraryPostRun = vi.fn(() => {
      readyWhenLibraryResumed.push(isArgon2Ready())
    })
    const target: Argon2Hooks = { Module: { postRun: libraryPostRun } }
    installArgon2BrowserLoader(target, { fetch: vi.fn(), document })

    const loading = target.loadArgon2WasmModule!()
    const script = document.head.querySelector(`script[src="${ARGON2_ASSET_URLS.glue}"]`)!
    script.dispatchEvent(new Event('load'))
    await loading
    script.remove()
    // The glue script has loaded, but the module is not running yet.
    expect(isArgon2Ready()).toBe(false)

    const postRun = target.Module!.postRun as () => void
    postRun()
    expect(isArgon2Ready()).toBe(true)
    // lib/argon2.js's own postRun (which resolves the hash) still runs, once,
    // and the bound is already stopped when it does.
    expect(libraryPostRun).toHaveBeenCalledTimes(1)
    expect(readyWhenLibraryResumed).toEqual([true])
    expect(isArgon2Unavailable()).toBe(false)
  })

  it('reports nothing on a successful load', async () => {
    const target: Argon2Hooks = { Module: {} }
    installArgon2BrowserLoader(target, {
      fetch: vi.fn(async () => new Response(new Uint8Array([0, 97, 115, 109]))),
      document,
    })
    await target.loadArgon2WasmBinary!()
    const loading = target.loadArgon2WasmModule!()
    const script = document.head.querySelector(`script[src="${ARGON2_ASSET_URLS.glue}"]`)!
    script.dispatchEvent(new Event('load'))
    await loading
    script.remove()
    expect(isArgon2Unavailable()).toBe(false)
  })
})

describe('installArgon2BrowserLoader', () => {
  it('fetches the WASM binary from the emitted asset URL', async () => {
    const target: Argon2Hooks = {}
    const bytes = new Uint8Array([0, 97, 115, 109])
    const fetchMock = vi.fn(async () => new Response(bytes))
    installArgon2BrowserLoader(target, { fetch: fetchMock, document })

    const loaded = await target.loadArgon2WasmBinary!()
    expect(fetchMock).toHaveBeenCalledWith(ARGON2_ASSET_URLS.wasm)
    expect(Array.from(loaded)).toEqual([0, 97, 115, 109])
  })

  it('rejects when the WASM binary cannot be fetched', async () => {
    const target: Argon2Hooks = {}
    installArgon2BrowserLoader(target, {
      fetch: vi.fn(async () => new Response('', { status: 404 })),
      document,
    })
    await expect(target.loadArgon2WasmBinary!()).rejects.toThrow(
      'argon2: failed to load the WASM binary',
    )
  })

  it('loads the Emscripten glue once, as a classic script', async () => {
    const target: Argon2Hooks = {}
    installArgon2BrowserLoader(target, { fetch: vi.fn(), document })

    const first = target.loadArgon2WasmModule!()
    const second = target.loadArgon2WasmModule!()
    const scripts = document.head.querySelectorAll(`script[src="${ARGON2_ASSET_URLS.glue}"]`)
    expect(scripts).toHaveLength(1)
    const script = scripts[0] as HTMLScriptElement
    expect(script.type).toBe('')
    script.dispatchEvent(new Event('load'))
    await expect(first).resolves.toBeUndefined()
    expect(second).toBe(first)
    script.remove()
  })

  it('removes a failed script so a later attempt can retry', async () => {
    const target: Argon2Hooks = {}
    installArgon2BrowserLoader(target, { fetch: vi.fn(), document })

    const attempt = target.loadArgon2WasmModule!()
    const script = document.head.querySelector(`script[src="${ARGON2_ASSET_URLS.glue}"]`)!
    script.dispatchEvent(new Event('error'))
    await expect(attempt).rejects.toThrow('argon2: failed to load the WASM module')
    expect(document.head.querySelector(`script[src="${ARGON2_ASSET_URLS.glue}"]`)).toBeNull()
  })

  it('leaves hooks that are already installed alone (Node test setup)', () => {
    const binary = vi.fn()
    const module = vi.fn()
    const target: Argon2Hooks = { loadArgon2WasmBinary: binary, loadArgon2WasmModule: module }
    installArgon2BrowserLoader(target, { fetch: vi.fn(), document })
    expect(target.loadArgon2WasmBinary).toBe(binary)
    expect(target.loadArgon2WasmModule).toBe(module)
  })
})
