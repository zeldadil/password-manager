/** @fileoverview SEC-001 Decision 1 — the one and only definition of the Argon2id
 * parameters (t_d31b31ee).
 *
 * This module deliberately has NO imports: it is loaded unchanged by the server
 * (`src/index.ts` re-exports it), by the future client derivation
 * (ADR-008 A §1.1, `t_7a8b2791`) and by the Playwright conformance check
 * (`tests/e2e/argon2id-conformance.spec.ts`). Never re-type these numbers anywhere
 * else — import them. Any change is a crypto decision update gated by AR-6, and
 * under ADR-008 a change of `pm-v1`.
 */

/** Argon2id KDF parameters per SEC-001 Decision 1.
 *
 * These are the canonical parameters stored in `users.kdf_params` and echoed to
 * clients; ADR-008 requires `kdfParams` to deep-equal this object, so its shape
 * (field names, no extra fields) must not change.
 */
export const KDF_PARAMS = {
  algorithm: 'argon2id',
  memory: 65536,    // 64 MiB in KiB
  iterations: 3,
  parallelism: 4,
  hashLength: 32,   // 256-bit output for AES-256
};

export type StoredKdfParams = typeof KDF_PARAMS;

/** Argon2 version 1.3 (0x13), RFC 9106. Both the server binding (`argon2` npm
 * package, default) and `argon2-browser` (hard-coded in its `lib/argon2.js`) use
 * it; the RFC 9106 vector in the conformance check would fail on any other
 * version. Kept outside `KDF_PARAMS` so the stored record shape is unchanged. */
export const ARGON2_VERSION = 0x13;

/** Exact `argon2-browser` version adopted by ADR-009 (Ze's decision #388).
 * `packages/crypto/package.json` must pin exactly this version; a unit test
 * enforces it. Upgrading means: change both, re-run the conformance check on all
 * three engines, and record it in ADR-009. */
export const ARGON2_BROWSER_VERSION = '1.18.0';
