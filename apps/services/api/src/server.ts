/**
 * API server factory.
 *
 * Creates and configures the Fastify server. Routes are registered as
 * small, single-responsibility plugins so later tasks can compose them:
 *
 *   - healthPlugin   (BE-001c)   → GET /health
 *   - openapiPlugin  (BE-001c)   → GET /openapi.json
 *   - envelopePlugin (BE-001d)   → envelope middleware on /api/v1
 *   - authPlugin     (BE-002a-e) → /auth/register, /auth/unlock, /auth/lock,
 *                                  /auth/status, /auth/refresh (see auth/index.ts)
 *   - foldersPlugin  (BE-003d)   → /api/v1/folders (tree + permission mask)
 *   - resourcesPlugin (BE-003b)  → /api/v1/resources (resource/secret split)
 *   - tagsPlugin     (BE-003e)   → /api/v1/tags (flat, many-to-many)
 *
 * ADR-002 Sec 5.1: the server holds no vault key, master password, or
 * ciphertext. Crypto lives in packages/crypto (gated by SEC-001); until
 * BE-002a, the API surface is infra-only.
 */

import type { FastifyInstance } from 'fastify';
import Fastify from 'fastify';
import { config, loadAutoLockTimeoutMs } from './config';
import { resolveLogger, type LoggerOverride } from './logger';
import { envelopePreSerialization } from './middleware/envelope';
import { createErrorHandler, notFoundHandler } from './middleware/error-handler';
import { healthPlugin } from './routes/health';
import { openapiPlugin } from './routes/openapi';
import { authPlugin } from './auth/index';
import { loadPreloginFakeKey, PRELOGIN_FAKE_KEY_ENV } from './auth/prelogin-key';
import { loadTrustProxy, TRUST_PROXY_ENV } from './client-ip';
import { getJwtSecret } from './auth/jwt';
import { loadRegistrationEnabled } from './auth/registration-config';
import { foldersPlugin } from './routes/folders';
import { resourcesPlugin } from './routes/resources';
import { tagsPlugin } from './routes/tags';

export interface CreateServerOptions {
  /** Override the logger (tests pass { logger: false } for clean output).
   * Security tests pass `{ level, stream }` to capture every log line and
   * assert that no secret is ever written (BE-OPB-3, ADR-008 A §2.2). */
  logger?: LoggerOverride;
}

/**
 * Build a Fastify instance with the skeleton routes registered.
 *
 * Safe to call repeatedly (e.g. in tests) — each call returns an
 * independent instance the caller is responsible for closing.
 */
export function createServer(opts?: CreateServerOptions): FastifyInstance {
  // ADR-008 A §3.1.1 (BE-OPB-4): resolved BEFORE the server exists, so a
  // production deployment without PRELOGIN_FAKE_KEY (or with a malformed one)
  // refuses to start instead of serving prelogin with a guessable key.
  const prelogin = loadPreloginFakeKey();

  // ADR-008 C §11 (t_61eb3e4a): `TRUST_PROXY` is validated before the server
  // exists too — `true`, hop counts and malformed entries refuse to start.
  const trustProxy = loadTrustProxy();

  // ADR-012 §6 (t_44832853): fail fast on the JWT signing variable too.
  // getJwtSecret() throws in production when it is missing or empty; calling
  // it here, before the server exists, makes src/index.ts exit 1 before
  // listen() instead of serving /health 200 and failing at the first token
  // signature. Outside production it returns the dev fallback (unchanged).
  // The value is not kept: every sign/verify call site re-resolves it.
  getJwtSecret();

  // t_527182b2: `REGISTRATION_ENABLED=false` closes POST /auth/register (403).
  // Any value other than unset/empty/true/false refuses to start, so a typo
  // cannot silently leave registration open.
  const registrationEnabled = loadRegistrationEnabled();

  // ADR-008 C §14 (t_05d122b2): AUTO_LOCK_TIMEOUT_MS is the session delay AND
  // the access-token lifetime. Unset/empty → 15 min; any other value that is
  // not an integer from 60000 to 3600000 refuses to start (it used to fall
  // back to 15 min silently). Read once, here: changing it needs a restart.
  loadAutoLockTimeoutMs();

  // t_3dde3705: production (src/index.ts passes no options) now logs pino
  // JSON on stdout at level warn, redacted, so the SEC-001 D4 IV-reuse event
  // and the 5xx lines are written somewhere. Off only under NODE_ENV=test.
  // See src/logger.ts.
  const logger = resolveLogger(opts?.logger);

  const server = Fastify({
    logger,
    // false → request.ip is the socket peer and X-Forwarded-For is ignored;
    // a list → request.ip is the rightmost X-Forwarded-For entry not owned by
    // a listed proxy (never the client-controlled leftmost entries).
    trustProxy,
  });

  if (trustProxy === false && process.env.NODE_ENV === 'production') {
    // Logged once, at startup (C §11): behind an untrusted proxy every client
    // shares the proxy's per-IP prelogin bucket.
    const warning =
      `${TRUST_PROXY_ENV} is not set in production: X-Forwarded-For is ignored, so if the API runs behind a ` +
      'reverse proxy every client shares one per-IP rate-limit bucket (prelogin, register)';
    // With the logger off (NODE_ENV=test without a logger option, or an
    // explicit `logger: false`), server.log.warn writes nowhere, so the
    // warning goes to stderr instead (qa r1 D1). In production the default
    // logger is on (t_3dde3705): the warning is a pino JSON line on stdout.
    if (logger) server.log.warn(warning);
    else console.warn(`[api] warning: ${warning}`);
  }

  if (prelogin.ephemeral) {
    // The variable NAME only — never a key value (AR-2).
    server.log.warn(
      `${PRELOGIN_FAKE_KEY_ENV} is not set: using a random per-process key (allowed outside production only)`,
    );
  }

  // ── Envelope middleware (BE-001d) ──────────────────────────────
  // Installed at the ROOT scope (not via register) so the preSerialization
  // hook is inherited by every route plugin registered below — including
  // future /api/v1 sibling plugins (e.g. resourcePlugin, BE-003b). The hook
  // itself guards on the /api/v1 path prefix, so infra endpoints served at
  // the root (/health, /openapi.json) are left unwrapped (ADR-002 §3.1).
  server.addHook('preSerialization', envelopePreSerialization);

  // ── Global error handler (BE-001f) ────────────────────────────────
  // Every thrown error, 404, and validation failure is converted here into
  // an ADR-004 envelope (no stack traces, no leaked internals). Installed at
  // the ROOT scope so health/openapi/future resource plugins all inherit it.
  // See src/middleware/error-handler.ts.
  server.setErrorHandler(
    createErrorHandler({ log: server.log, nodeEnv: config.nodeEnv }),
  );

  // ── Global 404 handler (BE-001f) ────────────────────────────────
  // Fastify's default 404 bypasses setErrorHandler, so unknown paths would
  // return a raw Fastify body instead of an ADR-004 error envelope. This
  // handler throws a 404 error that flows through the error handler above,
  // giving every unmatched route a consistent error envelope (no stack leak).
  server.setNotFoundHandler(notFoundHandler);

  server.register(healthPlugin);
  server.register(openapiPlugin);
  server.register(authPlugin, { preloginFakeKey: prelogin.key, registrationEnabled });
  server.register(foldersPlugin, { prefix: '/api/v1' });
  server.register(resourcesPlugin, { prefix: '/api/v1' });
  server.register(tagsPlugin, { prefix: '/api/v1' });

  return server;
}

export { config };
