/** @fileoverview Frozen pm-v1 client-derivation vectors (t_7a8b2791, ADR-008 A §1 + C §1).
 *
 * Byte strings use the spaced-hex layout of RFC 5869 / RFC 9106 (see `hexBytes`).
 *
 * AR-4: nothing here is a real password, key or credential.
 *   - RFC5869_CASE_1 is the public HKDF-SHA256 test case 1 of RFC 5869 Appendix A.1.
 *   - PM_V1_REFERENCE uses synthetic, self-describing inputs. Its expected values
 *     were produced by an implementation INDEPENDENT of `src/client-derivation.ts`
 *     (native `argon2` binding via `nativeArgon2idRaw` in tests/helpers + `node:crypto` `hkdfSync` +
 *     `createHmac`), and `tests/client-derivation.test.ts` recomputes them that way on
 *     every run, so a hand-edited value goes red.
 */

import { hexBytes } from './argon2id-vectors';

/** RFC 5869 Appendix A.1 — Test Case 1 (basic test case with SHA-256). */
export const RFC5869_CASE_1 = {
  ikm: new Uint8Array(22).fill(0x0b),
  salt: hexBytes('00 01 02 03 04 05 06 07 08 09 0a 0b 0c'),
  info: hexBytes('f0 f1 f2 f3 f4 f5 f6 f7 f8 f9'),
  length: 42,
  okm: hexBytes(
    '3c b2 5f 25 fa ac d5 7a 90 43 4f 64 d0 36 2f 2a 2d 2d 0a 90 cf 1a 5a 4c 5d b0 2d 56 ec c4 c5 bf 34 00 72 08 d5 b8 87 18 58 65',
  ),
} as const;

/** Synthetic master password of the reference vector, NFC form. It contains
 * characters whose NFD form differs (Å, ö, é decompose), plus a 4-byte UTF-8 emoji. */
const REFERENCE_PASSPHRASE_NFC = 'pm-v1 synthetic reference vector \u00c5ngstr\u00f6m caf\u00e9 \u{1F511}'.normalize('NFC');

/** pm-v1 reference vector: (master password, salt, verifier_secret) →
 * (argon2Output, vaultKey, authProof), with the exact KDF_PARAMS. */
export const PM_V1_REFERENCE = {
  passphraseNfc: REFERENCE_PASSPHRASE_NFC,
  passphraseNfd: REFERENCE_PASSPHRASE_NFC.normalize('NFD'),
  /** user.salt — bytes 0x10..0x1f. */
  salt: hexBytes('10 11 12 13 14 15 16 17 18 19 1a 1b 1c 1d 1e 1f'),
  /** user.verifier_secret — bytes 0x20..0x3f. */
  verifierBytes: hexBytes(
    '20 21 22 23 24 25 26 27 28 29 2a 2b 2c 2d 2e 2f 30 31 32 33 34 35 36 37 38 39 3a 3b 3c 3d 3e 3f',
  ),
  /** Argon2id(UTF-8(NFC(password)), salt, KDF_PARAMS) — the HKDF IKM. */
  argon2Output: hexBytes(
    '6a 06 32 84 c1 d9 ef 5c 56 ad a4 e6 6f 6b 7e 0d b1 aa 2b 69 2d 21 16 7c b1 4a de 34 f0 a1 73 59',
  ),
  /** HKDF-SHA256(argon2Output, salt, "pm-v1/vault-encryption-key", 32). */
  vaultKey: hexBytes(
    '00 e2 a7 ac 11 70 5d 6b f5 7e a0 cc 46 28 c4 23 11 4d 14 7f f4 09 7e 15 35 89 b9 f8 98 a1 0d d1',
  ),
  /** HMAC-SHA256(HKDF-SHA256(argon2Output, salt, "pm-v1/auth-verifier", 32), verifier_secret). */
  authProof: hexBytes(
    '7b ec d1 d7 a6 b7 3d d6 d2 94 23 9f 2e 0b c2 8d 2c b5 e6 06 0f 74 8a 3d ec f4 5a da 21 4d 92 c2',
  ),
} as const;
