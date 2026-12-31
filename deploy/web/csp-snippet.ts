/**
 * Generates the Caddy snippet that sends the SEC-001 web Content-Security-Policy
 * (ADR-012 §3, t_d91d323b).
 *
 * The policy is never retyped by hand: this script imports the single source of
 * truth, `WEB_CONTENT_SECURITY_POLICY` in apps/web/csp.ts, and writes
 *
 *   header >Content-Security-Policy "<value>"
 *
 * to the path given as the first argument (stdout when absent). The web image
 * runs it at build time (`node --experimental-strip-types`), so the Caddyfile
 * header and csp.ts cannot drift apart.
 *
 * It refuses (exit 1) a policy that the Caddyfile quoting could alter: empty,
 * or containing a double quote, a backslash, a brace, a control character or a
 * Caddy placeholder.
 */
import { writeFileSync } from 'node:fs'
import { CONTENT_SECURITY_POLICY_HEADER, WEB_CONTENT_SECURITY_POLICY } from '../../apps/web/csp.ts'

export function cspSnippet(name: string, policy: string): string {
  if (name !== 'Content-Security-Policy') {
    throw new Error(`unexpected header name: ${name}`)
  }
  // Caddyfile double-quoted tokens: `"` ends the token, `\` escapes, `{` / `}`
  // start placeholders. A newline or other control character would split it.
  if (policy.length === 0 || /["\\{}\u0000-\u001f\u007f]/.test(policy)) {
    throw new Error('the CSP value cannot be written safely into a Caddyfile string')
  }
  // `>` defers the header operation, so it applies to every response, also
  // after the upstream (reverse_proxy) has written its own headers.
  return `# GENERATED at image build from apps/web/csp.ts — do not edit.\nheader >${name} "${policy}"\n`
}

const out = process.argv[2]
try {
  const text = cspSnippet(CONTENT_SECURITY_POLICY_HEADER, WEB_CONTENT_SECURITY_POLICY)
  if (out) writeFileSync(out, text)
  else process.stdout.write(text)
} catch (err) {
  console.error(`[csp-snippet] ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
}
