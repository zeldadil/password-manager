/** @fileoverview Test-only reference: raw Argon2id through the native `argon2`
 * npm binding.
 *
 * This is the former server-side `deriveVaultKey()` of `src/index.ts`, moved
 * here by t_5702439c. ADR-008 C §8 forbids any key derivation on the server,
 * so the server barrel no longer offers it. The tests still need an
 * independent implementation to check the browser path against:
 *   - argon2id-conformance.test.ts recomputes the frozen SEC-001 vectors;
 *   - client-derivation.test.ts recomputes the pm-v1 client derivation.
 *
 * Keep it under tests/: `server-barrel-surface.test.ts` fails if `src/`
 * imports the native binding again or exports a derivation function.
 *
 * AR-1: the native `argon2` binding (libargon2), no home-grown construction.
 * AR-4: callers pass synthetic inputs only.
 */

import argon2 from 'argon2';
import { KDF_PARAMS, type StoredKdfParams } from '../../src/kdf-params';

/** Raw Argon2id output (`hashLength` bytes) for `password` and `salt`. */
export async function nativeArgon2idRaw(
  password: Buffer,
  salt: Buffer,
  params: StoredKdfParams = KDF_PARAMS,
): Promise<Buffer> {
  const hash = await argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: params.memory,
    timeCost: params.iterations,
    parallelism: params.parallelism,
    hashLength: params.hashLength,
    salt,
    raw: true,
  });
  return Buffer.from(hash);
}
