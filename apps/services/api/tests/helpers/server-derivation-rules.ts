/** @fileoverview Module specifiers api src/ must never load (t_03dc27f5; ADR-008 C §8).
 *
 * Test type: test helper (constant only).
 *
 * The server never derives a key: no native Argon2 binding, no browser Argon2,
 * and not the client derivation entry of the crypto package. Used by
 * `tests/auth/unlock-security.test.ts` (scan of src/) and pinned, form by form,
 * by `tests/module-specifier-scan.test.ts`.
 */
export const API_FORBIDDEN_MODULES = ['argon2', 'argon2-browser', '@password-manager/crypto/client'] as const;
