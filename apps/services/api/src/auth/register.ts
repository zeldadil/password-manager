/** @fileoverview Registration route — POST /auth/register, protocol pm-v1
 * (BE-OPB-3, t_d3d7ac3d; normative reference ADR-008 Part A §2, Part C).
 *
 * The client derives everything (A §1); the master password never reaches the
 * server (A §2: "One request. The master password never appears in it.").
 *
 *   request  (A §2.1): email, username, salt, kdfParams, verifierSecret,
 *                      authProof, vaultKeyEncrypted, vaultKeyIv, vaultKeyTag
 *   server   (A §2.2): serverSalt   = 32 bytes from the CSPRNG (randomBytes)
 *                      verifierHash = HMAC-SHA256(key = serverSalt, message = authProof)
 *                      stores serverSalt + verifierHash, DISCARDS authProof
 *   response (A §2.3): 201 { id, email, username, kdfParams } — no secret material
 *
 * The server runs no key derivation here (C §8): the only primitive is one
 * HMAC-SHA256 from node:crypto (AR-1, no home-grown crypto).
 *
 * Also creates the user's vault (ADR-003 §3.2: 1:1 Vault per User in MVP), in
 * the same transaction as the user row, so every vault-scoped FK is satisfiable
 * as soon as registration returns.
 *
 * AR-2: `authProof` is never written to the DB, never logged, and is removed
 * from the request body and zeroed as soon as `verifierHash` is computed.
 * Validation errors name fields, never values.
 * AR-3: tests/auth/register.test.ts (integration + security) and
 * tests/auth/register-body.unit.test.ts.
 *
 * Abuse controls (t_527182b2, decision by architect after security review
 * t_72879f5b; tests in tests/auth/register-abuse.test.ts):
 *  - `REGISTRATION_ENABLED=false` (registration-config.ts) → generic 403 for
 *    every request, before the body is parsed and before the rate limiter.
 *  - Per-client-IP limit, same mechanism and same bucket key as prelogin
 *    (ADR-008 A §6.3, C §11: `rateLimitKey(request.ip)`, `TRUST_PROXY`-aware):
 *    20 requests per minute, then 429 + Retry-After. A separate limiter
 *    instance: registering never spends the prelogin budget and vice versa.
 *  - The 409 on an existing email/username is kept on purpose (decision: on a
 *    self-hosted instance the message helps the user); the limit bounds the
 *    enumeration it allows.
 */

import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { db } from '../db';
import { users, vaults } from '../schema';
import { eq } from 'drizzle-orm';
import { KDF_PARAMS } from '@password-manager/crypto';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { stripOnError } from './strip-proofs';
import { createFixedWindowLimiter, type FixedWindowLimiter } from './ip-rate-limit';
import { rateLimitKey } from '../client-ip';
import {
  validateRegisterBody,
  disallowedFieldError,
  type RegisterValidationError,
} from './register-body';

/** serverSalt size, ADR-008 A §2.2 (HMAC-SHA256 key; justification in A §2.2). */
export const SERVER_SALT_BYTES = 32;

/** t_527182b2 — same numbers as the prelogin limit (ADR-008 A §6.3). */
export const REGISTER_RATE_LIMIT = 20;
export const REGISTER_RATE_WINDOW_MS = 60 * 1000;

export interface RegisterPluginOptions {
  /** `REGISTRATION_ENABLED` (registration-config.ts); false → 403. Default true. */
  registrationEnabled?: boolean;
  /** Override the limiter (tests). Default: 20 per 60 s, `Date.now`. */
  limiter?: FixedWindowLimiter;
}

/** Wire body, ADR-008 A §2.1. All binary fields are standard padded base64. */
export interface RegisterBody {
  email: string;
  username: string;
  salt: string;
  kdfParams: typeof KDF_PARAMS;
  verifierSecret: string;
  authProof: string;
  vaultKeyEncrypted: string;
  vaultKeyIv: string;
  vaultKeyTag: string;
}

/** 201 body, ADR-008 A §2.3. */
export interface RegisterResponse {
  id: string;
  email: string;
  username: string;
  kdfParams: typeof KDF_PARAMS;
}

/** A 400 that flows through the global error handler (BE-001f) exactly like an
 * Ajv validation failure: ADR-004 envelope, `field` = the offending field. */
function badRequest(error: RegisterValidationError): FastifyError {
  const err = new Error('Invalid registration body') as FastifyError;
  err.statusCode = 400;
  err.code = 'FST_ERR_VALIDATION';
  err.validation = [
    { keyword: 'pm-v1', schemaPath: '', params: {}, instancePath: error.field, message: error.message },
  ];
  return err;
}

/** Generic 403: the error handler replaces the message with the standard
 * per-status one, so the reply does not say why. */
function registrationClosed(): FastifyError {
  const err = new Error('Registration is disabled') as FastifyError;
  err.statusCode = 403;
  return err;
}

function tooManyRequests(): FastifyError {
  const err = new Error('Register rate limit exceeded') as FastifyError;
  err.statusCode = 429;
  return err;
}

function conflict(reply: FastifyReply, message: string) {
  return reply.code(409).send({ error: 'Conflict', message });
}

function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  const causeCode = (err as { cause?: { code?: unknown } } | null)?.cause?.code;
  return code === 'SQLITE_CONSTRAINT_UNIQUE' || causeCode === 'SQLITE_CONSTRAINT_UNIQUE';
}

const kdfParamsSchema = {
  type: 'object',
  properties: {
    algorithm: { type: 'string' },
    memory: { type: 'integer' },
    iterations: { type: 'integer' },
    parallelism: { type: 'integer' },
    hashLength: { type: 'integer' },
  },
} as const;

export function registerPlugin(server: FastifyInstance, opts: RegisterPluginOptions = {}): void {
  const registrationEnabled = opts.registrationEnabled ?? true;
  const limiter =
    opts.limiter ??
    createFixedWindowLimiter({ limit: REGISTER_RATE_LIMIT, windowMs: REGISTER_RATE_WINDOW_MS });

  server.post<{ Body: RegisterBody; Reply: RegisterResponse }>(
    '/auth/register',
    {
      // Runs before body parsing: a closed instance or a throttled client
      // never reaches validation, the DB lookups or the HMAC.
      onRequest: async (request: FastifyRequest, reply: FastifyReply) => {
        if (!registrationEnabled) throw registrationClosed();
        const decision = limiter.hit(rateLimitKey(request.ip));
        if (!decision.allowed) {
          reply.header('retry-after', String(decision.retryAfterSec));
          throw tooManyRequests();
        }
      },
      // AR-2 (t_85fbdb70): any error before (or after) the delete below —
      // preValidation, `required` schema, handler validator — drops authProof
      // from request.body before the error handler / onResponse run.
      onError: stripOnError(['authProof']),
      // Reject password-shaped / unknown keys BEFORE schema validation, so the
      // error names the offending field even if other fields are also missing
      // (e.g. a legacy { masterPassword, email, username } body).
      preValidation: async (request) => {
        const body = request.body;
        if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
          const disallowed = disallowedFieldError(body as unknown as Record<string, unknown>);
          if (disallowed) throw badRequest(disallowed);
        }
      },
      schema: {
        // Body checks are done in validateRegisterBody on the raw JSON: Fastify's
        // default Ajv coerces types and strips additional properties, which would
        // defeat the strict kdfParams equality and the password-field rejection
        // (see register-body.ts). Only the top-level type and the required list
        // are declared here (neither coerces nor strips).
        body: {
          type: 'object',
          required: [
            'email',
            'username',
            'salt',
            'kdfParams',
            'verifierSecret',
            'authProof',
            'vaultKeyEncrypted',
            'vaultKeyIv',
            'vaultKeyTag',
          ],
        },
        response: {
          // Fastify serializes ONLY these properties: anything else a future
          // change might add to the reply object is dropped, not leaked.
          201: {
            type: 'object',
            required: ['id', 'email', 'username', 'kdfParams'],
            properties: {
              id: { type: 'string' },
              email: { type: 'string' },
              username: { type: 'string' },
              kdfParams: kdfParamsSchema,
            },
            additionalProperties: false,
          },
        },
      },
    },
    async (request: FastifyRequest<{ Body: RegisterBody }>, reply: FastifyReply) => {
      const result = validateRegisterBody(request.body);
      if (!result.ok) throw badRequest(result.error);
      const input = result.value;

      // A §2.2: compute verifierHash, then discard authProof — drop the wire
      // copy from the request object and zero the decoded bytes, so nothing
      // later in the request lifecycle (hooks, error handler, logger) sees it.
      const serverSalt = randomBytes(SERVER_SALT_BYTES);
      const verifierHash = createHmac('sha256', serverSalt).update(input.authProof).digest();
      input.authProof.fill(0);
      delete (request.body as Partial<RegisterBody>).authProof;

      // Already trimmed and lowercased by validateRegisterBody (C §12): the
      // rules were checked on exactly these strings.
      const { email, username } = input;
      const { salt, verifierSecret, vaultKeyEncrypted, vaultKeyIv, vaultKeyTag } = input;

      const existingEmail = await db.query.users.findFirst({ where: eq(users.email, email) });
      if (existingEmail) return conflict(reply, 'A user with this email already exists');

      const existingUsername = await db.query.users.findFirst({
        where: eq(users.username, username),
      });
      if (existingUsername) return conflict(reply, 'This username is already taken');

      const id = randomUUID();
      const now = new Date();

      try {
        db.transaction((tx) => {
          tx.insert(users)
            .values({
              id,
              email,
              username,
              salt,
              kdfParams: JSON.stringify(KDF_PARAMS),
              vaultKeyEncrypted,
              vaultKeyIv,
              vaultKeyTag,
              verifierSecret,
              serverSalt,
              verifierHash,
              failedAttempts: 0,
              lockedUntil: null,
              settings: '{}',
              createdAt: now,
              updatedAt: now,
            })
            .run();
          // ADR-003 §3.2: exactly one vault per user in MVP.
          tx.insert(vaults)
            .values({
              id: randomUUID(),
              ownerId: id,
              name: 'My Vault',
              version: 1,
              createdAt: now,
              updatedAt: now,
            })
            .run();
        });
      } catch (err) {
        // Concurrent registration that passed the pre-checks: the UNIQUE
        // constraints on users.email / users.username still decide (409).
        if (isUniqueViolation(err)) {
          return conflict(reply, 'A user with this email or username already exists');
        }
        throw err;
      }

      return reply.code(201).send({ id, email, username, kdfParams: { ...KDF_PARAMS } });
    },
  );
}
