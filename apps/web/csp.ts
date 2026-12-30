/**
 * Content Security Policy of the web app — SEC-001 Vector 3 (decision t_c1c9b52e).
 *
 * The single source of truth for the policy string: vite.config.ts serves it on
 * every document under `vite preview` (the built bundle the E2E suite runs), and
 * the E2E spec tests/e2e/web/security-csp.spec.ts compares the served header to
 * it. The production reverse proxy must send the same value.
 *
 * - `'wasm-unsafe-eval'` allows compiling WebAssembly only (the Argon2id module,
 *   ADR-009). JavaScript `eval`, `new Function`, inline scripts and inline event
 *   handlers stay blocked; `'unsafe-eval'` and `'unsafe-inline'` are refused.
 * - No `report-uri` / `report-to`: reporting in V1 is browser-side only.
 * - Not sent by the Vite dev server: see the comment in vite.config.ts.
 */
export const WEB_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

/** Enforcing header (never `-Report-Only`). */
export const CONTENT_SECURITY_POLICY_HEADER = 'Content-Security-Policy'

/** Response headers carrying the policy, in the shape Vite's `headers` options take. */
export const webCspHeaders: Record<string, string> = Object.freeze({
  [CONTENT_SECURITY_POLICY_HEADER]: WEB_CONTENT_SECURITY_POLICY,
})
