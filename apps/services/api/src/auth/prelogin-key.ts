/** @fileoverview `preloginFakeKey` loading — ADR-008 Part A §3.1.1, Part C §2
 * (BE-OPB-4, t_9a736039).
 *
 * A §3.1.1: "`preloginFakeKey` is a 32-byte server secret, generated once at
 * deployment and held in server configuration (same handling class as the JWT
 * signing secret — environment/secret store, never in the repo, never logged)."
 * C §2: no scheduled rotation; rotate only on suspected compromise.
 *
 * Source: the `PRELOGIN_FAKE_KEY` environment variable, standard padded base64
 * of exactly 32 bytes (A §1.4 wire encoding), e.g. `openssl rand -base64 32`.
 *
 * Fail-closed rules:
 *   - NODE_ENV=production and the variable unset/empty → throw. `createServer()`
 *     calls this before building the server, so the API refuses to start.
 *   - Variable set but not canonical base64 of exactly 32 bytes → throw in
 *     EVERY environment (a truncated or mistyped key must never be used).
 *   - Outside production and unset → a fresh random key for this process only
 *     (`ephemeral: true`). Unlike the JWT dev fallback, no fixed value is kept in
 *     the repository. Fake parameters are then stable for the process lifetime
 *     but change on restart, which is acceptable for development and tests.
 *
 * AR-2: error messages name the variable, never its value. The key is never
 * logged and never leaves this module except as the returned Buffer.
 */

import { randomBytes } from 'node:crypto';

/** Environment variable holding the key (base64, 32 bytes). */
export const PRELOGIN_FAKE_KEY_ENV = 'PRELOGIN_FAKE_KEY';

/** Key size, ADR-008 A §3.1.1. */
export const PRELOGIN_FAKE_KEY_BYTES = 32;

// Standard alphabet, padding mandatory (A §1.4). 32 bytes → 44 chars ending "=".
const BASE64_32_BYTES = /^[A-Za-z0-9+/]{43}=$/;

export interface PreloginFakeKey {
  readonly key: Buffer;
  /** true when no key was configured and a per-process random key is used. */
  readonly ephemeral: boolean;
}

export function loadPreloginFakeKey(env: NodeJS.ProcessEnv = process.env): PreloginFakeKey {
  const value = env[PRELOGIN_FAKE_KEY_ENV];

  if (value === undefined || value === '') {
    if (env.NODE_ENV === 'production') {
      throw new Error(`${PRELOGIN_FAKE_KEY_ENV} must be set in production`);
    }
    return { key: randomBytes(PRELOGIN_FAKE_KEY_BYTES), ephemeral: true };
  }

  const key = BASE64_32_BYTES.test(value) ? Buffer.from(value, 'base64') : null;
  // Re-encoding rejects non-canonical forms (non-zero trailing bits).
  if (!key || key.length !== PRELOGIN_FAKE_KEY_BYTES || key.toString('base64') !== value) {
    throw new Error(
      `${PRELOGIN_FAKE_KEY_ENV} must be the standard base64 encoding of exactly ${PRELOGIN_FAKE_KEY_BYTES} bytes`,
    );
  }
  return { key, ephemeral: false };
}
