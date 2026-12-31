/**
 * Prints the SEC-001 web CSP (apps/web/csp.ts) for the Docker smoke test
 * (ADR-012 §7, t_d91d323b). The smoke compares the header Caddy serves with
 * this value, read straight from the source of truth — not from the image.
 *
 *   node --experimental-strip-types --no-warnings deploy/smoke/print-csp.ts
 */
import { WEB_CONTENT_SECURITY_POLICY } from '../../apps/web/csp.ts'

process.stdout.write(`${WEB_CONTENT_SECURITY_POLICY}\n`)
