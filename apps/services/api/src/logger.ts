/**
 * Logger resolution for createServer() (t_3dde3705).
 *
 * SEC-001 Decision 4 says "Implementors must log and alert on any nonce
 * collision", and Decision 5 / Vector 4 asks for redacted server-side error
 * lines. Before this card the Fastify logger was OFF everywhere except
 * development, which includes production: src/index.ts calls createServer()
 * with no options. The IV-reuse security event (routes/resources.ts) and the
 * 5xx lines (middleware/error-handler.ts) were therefore written nowhere.
 *
 * Resolution, by NODE_ENV read when the server is created:
 *
 *   explicit `logger` option → used as is (tests capture lines with a stream)
 *   development (or unset)   → Fastify default: pino JSON, level info
 *   test                     → off (vitest output stays readable; the suites
 *                              that assert on log lines pass their own stream)
 *   anything else            → pino JSON on stdout, level `warn`, with
 *                              redaction paths — production, and any other
 *                              value such as "staging" (fail towards logging)
 *
 * Why `warn`: security events and error lines are logged at warn or above,
 * while the per-request "incoming request / request completed" lines are
 * info. Those carry the URL and the client address; they are not needed to
 * trace an incident, so production leaves them out.
 *
 * Why stdout: the container's log driver collects it (ADR-012). Rotation is
 * the driver's job, not the process's. The stream is `process.stdout` itself,
 * not pino's default fd-1 destination, so a test can observe exactly what the
 * process writes.
 *
 * Redaction is defence in depth. Fastify's request serializer logs no header
 * and no body, and call sites log ids only (AR-2). The paths below make sure
 * that a future `log.warn({ req: request.raw })` or `{ body }` still cannot
 * write an Authorization header, a cookie or a request body.
 */
import type { FastifyServerOptions } from 'fastify';

/** Minimum level written outside development and test. */
export const PRODUCTION_LOG_LEVEL = 'warn';

/** Replacement value for every redacted path. */
export const LOG_REDACTED = '[REDACTED]';

/** pino redaction paths for the production logger. */
export const LOG_REDACT_PATHS: readonly string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.body',
  'request.headers.authorization',
  'request.headers.cookie',
  'request.body',
  'headers.authorization',
  'headers.cookie',
  'res.headers["set-cookie"]',
  'body',
];

/** The `logger` option accepted by createServer() (see CreateServerOptions). */
export type LoggerOverride =
  | boolean
  | { level?: string; stream?: { write(msg: string): void } };

/**
 * The Fastify `logger` option for a server created under `nodeEnv`.
 * `override` is CreateServerOptions.logger; it wins when set.
 */
export function resolveLogger(
  override: LoggerOverride | undefined,
  nodeEnv: string = process.env.NODE_ENV ?? 'development',
): FastifyServerOptions['logger'] {
  if (override !== undefined) return override;
  if (nodeEnv === 'development') return true;
  if (nodeEnv === 'test') return false;
  return {
    level: PRODUCTION_LOG_LEVEL,
    stream: process.stdout,
    redact: { paths: [...LOG_REDACT_PATHS], censor: LOG_REDACTED },
  };
}
