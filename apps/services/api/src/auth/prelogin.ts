/** @fileoverview Prelogin route — POST /auth/prelogin, protocol pm-v1
 * (BE-OPB-4, t_9a736039; normative reference ADR-008 Part A §3.1, §3.1.1,
 * §6.3, Part C).
 *
 *   request  (A §3.1): { identifier } — email or username
 *   response (A §3.1): 200 { salt, kdfParams, verifierSecret } IN ALL CASES,
 *                      existing account or not
 *
 * Unknown accounts (A §3.1.1) get stable fake parameters, derived from the
 * server key `preloginFakeKey` (see prelogin-key.ts) and the identifier
 * lowercased and trimmed:
 *
 *   fakeSalt           = HMAC-SHA256(preloginFakeKey, "pm-v1/fake-salt/"   || identifier)[0..15]
 *   fakeVerifierSecret = HMAC-SHA256(preloginFakeKey, "pm-v1/fake-secret/" || identifier)[0..31]
 *   fakeKdfParams      = KDF_PARAMS
 *
 * The prefixes are ASCII, the identifier is UTF-8 (A §1.4), `||` is byte
 * concatenation. Repeated calls are byte-identical, and the reply has the same
 * keys, key order, encodings and lengths as a real account's.
 *
 * Both fake values are computed on every request, before the lookup, so the
 * work done does not depend on whether the account exists.
 *
 * Rate limit (A §6.3): 20 requests per minute per client IP, then 429. The
 * limiter runs in `onRequest` (before body parsing) and never touches
 * `failed_attempts` / `locked_until`. The bucket key is `rateLimitKey(request.ip)`
 * (C §11, t_61eb3e4a, see ../client-ip.ts): `request.ip` is the socket address
 * unless `TRUST_PROXY` lists the reverse proxies, in which case it is the
 * rightmost X-Forwarded-For entry not owned by a listed proxy; IPv4-mapped
 * addresses are keyed as IPv4 and native IPv6 by its /64 prefix.
 *
 * Malformed bodies (identifier missing, not a string, empty after trimming,
 * longer than MAX_IDENTIFIER_LENGTH) get the standard ADR-004 400: that
 * depends only on the request, never on whether an account exists.
 *
 * The only primitive is HMAC-SHA256 from node:crypto (AR-1). AR-2: the key and
 * the identifier are never logged; nothing in this file writes to the log.
 * AR-3: tests/auth/prelogin.test.ts (integration + security) and
 * tests/auth/prelogin-unit.test.ts.
 */

import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHmac } from 'node:crypto';
import { eq, or } from 'drizzle-orm';
import { KDF_PARAMS } from '@password-manager/crypto';
import { db } from '../db';
import { users } from '../schema';
import { createFixedWindowLimiter, type FixedWindowLimiter } from './ip-rate-limit';
import { rateLimitKey } from '../client-ip';

/** A §6.3 — 20 requests per minute per client IP. */
export const PRELOGIN_RATE_LIMIT = 20;
export const PRELOGIN_RATE_WINDOW_MS = 60 * 1000;

/** Upper bound on the identifier length (anti-abuse only: an RFC 5321 address
 * is at most 254 characters and a username at most 32). */
export const MAX_IDENTIFIER_LENGTH = 320;

/** A §3.1.1 domain-separation prefixes (ASCII, no trailing NUL). */
export const FAKE_SALT_PREFIX = 'pm-v1/fake-salt/';
export const FAKE_SECRET_PREFIX = 'pm-v1/fake-secret/';

/** Sizes, A §3.1. */
export const PRELOGIN_SALT_BYTES = 16;
export const PRELOGIN_VERIFIER_SECRET_BYTES = 32;

export interface PreloginBody {
  identifier: string;
}

export interface PreloginResponse {
  salt: string;
  kdfParams: typeof KDF_PARAMS;
  verifierSecret: string;
}

export interface PreloginPluginOptions {
  /** 32-byte server key (prelogin-key.ts). */
  preloginFakeKey: Buffer;
  /** Override the limiter (tests). Default: 20 per 60 s, `Date.now`. */
  limiter?: FixedWindowLimiter;
}

/** A §3.1.1 and A §3.2 step 1: lowercased and trimmed. */
export function normalizeIdentifier(identifier: string): string {
  return identifier.trim().toLowerCase();
}

/** A §3.1.1 — deterministic fake parameters for `normalizedIdentifier`. */
export function deriveFakePreloginParams(
  preloginFakeKey: Buffer,
  normalizedIdentifier: string,
): { salt: Buffer; verifierSecret: Buffer } {
  const id = Buffer.from(normalizedIdentifier, 'utf8');
  const mac = (prefix: string) =>
    createHmac('sha256', preloginFakeKey)
      .update(Buffer.concat([Buffer.from(prefix, 'ascii'), id]))
      .digest();
  const salt = mac(FAKE_SALT_PREFIX).subarray(0, PRELOGIN_SALT_BYTES);
  const verifierSecret = mac(FAKE_SECRET_PREFIX).subarray(0, PRELOGIN_VERIFIER_SECRET_BYTES);
  return { salt, verifierSecret };
}

function badRequest(message: string): FastifyError {
  const err = new Error('Invalid prelogin body') as FastifyError;
  err.statusCode = 400;
  err.code = 'FST_ERR_VALIDATION';
  err.validation = [{ keyword: 'pm-v1', schemaPath: '', params: {}, instancePath: '/identifier', message }];
  return err;
}

function tooManyRequests(): FastifyError {
  const err = new Error('Prelogin rate limit exceeded') as FastifyError;
  err.statusCode = 429;
  return err;
}

/** Stored kdf_params is JSON text (register.ts stores JSON.stringify(KDF_PARAMS)
 * in a `mode: 'json'` column, so it may come back as a string or an object). */
function storedKdfParams(value: unknown): typeof KDF_PARAMS {
  return (typeof value === 'string' ? JSON.parse(value) : value) as typeof KDF_PARAMS;
}

/** Same lookup as A §3.2 step 1: register lowercases both columns, so an exact
 * match on the normalized identifier. One query whatever the outcome (no extra
 * round trip that would only happen for unknown accounts); an email match wins
 * over a username match. */
async function findUser(identifier: string) {
  const rows = await db.query.users.findMany({
    where: identifierMatch(identifier),
    limit: 2,
  });
  return pickIdentifiedUser(rows, identifier);
}

/** WHERE clause of the A §3.2 step 1 lookup, shared with unlock.ts so both
 * steps resolve the same account. `identifier` is already normalized. */
export function identifierMatch(identifier: string) {
  return or(eq(users.email, identifier), eq(users.username, identifier));
}

/** At most two rows match (one by email, one by username); the email match
 * wins. Shared with unlock.ts. */
export function pickIdentifiedUser<T extends { email: string }>(rows: T[], identifier: string): T | undefined {
  return rows.find((row) => row.email === identifier) ?? rows[0];
}

export function preloginPlugin(server: FastifyInstance, opts: PreloginPluginOptions): void {
  const { preloginFakeKey } = opts;
  const limiter =
    opts.limiter ??
    createFixedWindowLimiter({ limit: PRELOGIN_RATE_LIMIT, windowMs: PRELOGIN_RATE_WINDOW_MS });

  server.post<{ Body: PreloginBody; Reply: PreloginResponse }>(
    '/auth/prelogin',
    {
      onRequest: async (request: FastifyRequest, reply: FastifyReply) => {
        const decision = limiter.hit(rateLimitKey(request.ip));
        if (!decision.allowed) {
          reply.header('retry-after', String(decision.retryAfterSec));
          throw tooManyRequests();
        }
      },
      schema: {
        // Only the top-level shape is declared: Fastify's Ajv coerces types
        // (a numeric identifier would silently become a string), so the
        // identifier itself is checked in the handler.
        body: { type: 'object', required: ['identifier'] },
        response: {
          // Fixed key order and nothing else: a real and a fake reply
          // serialize to the same shape.
          200: {
            type: 'object',
            required: ['salt', 'kdfParams', 'verifierSecret'],
            properties: {
              salt: { type: 'string' },
              kdfParams: {
                type: 'object',
                required: ['algorithm', 'memory', 'iterations', 'parallelism', 'hashLength'],
                properties: {
                  algorithm: { type: 'string' },
                  memory: { type: 'integer' },
                  iterations: { type: 'integer' },
                  parallelism: { type: 'integer' },
                  hashLength: { type: 'integer' },
                },
                additionalProperties: false,
              },
              verifierSecret: { type: 'string' },
            },
            additionalProperties: false,
          },
        },
      },
    },
    async (request: FastifyRequest<{ Body: PreloginBody }>, reply: FastifyReply) => {
      const rawIdentifier: unknown = request.body.identifier;
      if (typeof rawIdentifier !== 'string') throw badRequest('must be a string');
      const identifier = normalizeIdentifier(rawIdentifier);
      if (identifier.length === 0 || identifier.length > MAX_IDENTIFIER_LENGTH) {
        throw badRequest(`must be 1 to ${MAX_IDENTIFIER_LENGTH} characters`);
      }

      // Computed for every request (A §3.1.1), used only if no account matches.
      const fake = deriveFakePreloginParams(preloginFakeKey, identifier);

      const user = await findUser(identifier);
      // Destructured so both branches go through the same encoding below.
      const { salt, verifierSecret } = user ?? fake;
      const kdfParams = user ? storedKdfParams(user.kdfParams) : { ...KDF_PARAMS };
      const b64 = (bytes: Buffer) => bytes.toString('base64');

      return reply.code(200).send({ salt: b64(salt), kdfParams, verifierSecret: b64(verifierSecret) });
    },
  );
}
