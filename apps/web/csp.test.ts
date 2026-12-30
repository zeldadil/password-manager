// @vitest-environment node
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer as createViteServer, type UserConfig, type ViteDevServer } from 'vite'
import {
  CONTENT_SECURITY_POLICY_HEADER,
  WEB_CONTENT_SECURITY_POLICY,
  webCspHeaders,
} from './csp.ts'
import viteConfig from './vite.config.ts'

/** `{ directive: [sources...] }` for a serialized policy. */
function directives(policy: string): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const part of policy.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/)
    if (name) out[name.toLowerCase()] = sources
  }
  return out
}

/** Header names of a Vite `headers` option, lower-cased. */
function headerNames(headers: Record<string, unknown> | undefined): string[] {
  return Object.keys(headers ?? {}).map((h) => h.toLowerCase())
}

const config = viteConfig as UserConfig

describe('WEB_CONTENT_SECURITY_POLICY (SEC-001 Vector 3, t_c1c9b52e)', () => {
  it('is exactly the policy decided in SEC-001', () => {
    expect(WEB_CONTENT_SECURITY_POLICY).toBe(
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; " +
        "connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    )
  })

  it("allows WebAssembly compilation only: 'wasm-unsafe-eval', never 'unsafe-eval' nor 'unsafe-inline'", () => {
    const d = directives(WEB_CONTENT_SECURITY_POLICY)
    expect(d['script-src']).toEqual(["'self'", "'wasm-unsafe-eval'"])
    expect(WEB_CONTENT_SECURITY_POLICY).toContain("'wasm-unsafe-eval'")
    expect(WEB_CONTENT_SECURITY_POLICY).not.toMatch(/'unsafe-eval'/)
    expect(WEB_CONTENT_SECURITY_POLICY).not.toMatch(/'unsafe-inline'/)
    expect(WEB_CONTENT_SECURITY_POLICY).not.toMatch(/(^|\s)\*(\s|;|$)/)
  })

  it('locks down plugins, base URI, framing and form targets; no report endpoint', () => {
    const d = directives(WEB_CONTENT_SECURITY_POLICY)
    expect(d['object-src']).toEqual(["'none'"])
    expect(d['base-uri']).toEqual(["'none'"])
    expect(d['frame-ancestors']).toEqual(["'none'"])
    expect(d['form-action']).toEqual(["'self'"])
    expect(d['default-src']).toEqual(["'self'"])
    expect(d).not.toHaveProperty('report-uri')
    expect(d).not.toHaveProperty('report-to')
  })

  it('is sent as an enforcing header, not Report-Only', () => {
    expect(CONTENT_SECURITY_POLICY_HEADER).toBe('Content-Security-Policy')
    expect(webCspHeaders).toEqual({ 'Content-Security-Policy': WEB_CONTENT_SECURITY_POLICY })
  })
})

describe('vite.config.ts headers', () => {
  it('vite preview sends the shared policy constant', () => {
    expect(config.preview?.headers).toEqual(webCspHeaders)
    expect(config.preview?.headers?.[CONTENT_SECURITY_POLICY_HEADER]).toBe(
      WEB_CONTENT_SECURITY_POLICY,
    )
  })

  it('the dev server does NOT send it (React Refresh preamble and injected <style> are inline)', () => {
    // vite preview falls back to server.headers only when preview.headers is
    // unset, so the dev server must stay CSP-free on its own.
    expect(headerNames(config.server?.headers)).not.toContain('content-security-policy')
    expect(headerNames(config.server?.headers)).not.toContain('content-security-policy-report-only')
  })
})

describe('vite dev server (real HTTP response)', () => {
  let server: ViteDevServer
  let origin: string

  beforeAll(async () => {
    server = await createViteServer({
      configFile: fileURLToPath(new URL('./vite.config.ts', import.meta.url)),
      root: fileURLToPath(new URL('.', import.meta.url)),
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0 },
    })
    await server.listen()
    const { port } = server.httpServer?.address() as AddressInfo
    origin = `http://127.0.0.1:${port}`
  })

  afterAll(async () => {
    await server?.close()
  })

  it('serves the document without a Content-Security-Policy header', async () => {
    const res = await fetch(`${origin}/login`, { headers: { accept: 'text/html' } })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-security-policy')).toBeNull()
  })
})
