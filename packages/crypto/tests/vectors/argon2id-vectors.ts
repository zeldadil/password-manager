/** @fileoverview Frozen Argon2id vectors for the permanent conformance check
 * (t_d31b31ee). Shared by the unit test (`../argon2id-conformance.test.ts`, which
 * proves every vector against the server binding) and the Playwright spec
 * (`tests/e2e/argon2id-conformance.spec.ts`, which proves `argon2-browser` against
 * the same vectors in Chromium, Firefox and WebKit).
 *
 * Byte strings use the spaced-hex layout of RFC 9106 §5 so each value can be read
 * side by side with its source.
 *
 * AR-4: nothing here is a real password, key or credential.
 *   - RFC9106_ARGON2ID_VECTOR is the public test vector of RFC 9106 §5.3.
 *   - SEC001_VECTORS use synthetic, self-describing inputs; their tags were produced
 *     by the server binding (`argon2` npm package via `nativeArgon2idRaw` in tests/helpers) with
 *     SEC-001's KDF_PARAMS and are re-checked against it on every unit run.
 */

/** Parse RFC-style spaced hex ("0d 64 0d f5 …") into bytes. Throws on any
 * malformed input so a typo in a vector cannot silently become a shorter value. */
export function hexBytes(spaced: string): Uint8Array {
  const compact = spaced.replace(/\s+/g, '');
  if (compact.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(compact)) {
    throw new Error(`invalid hex byte string: ${spaced}`);
  }
  const out = new Uint8Array(compact.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(compact.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** Lower-case hex of a byte array (for comparisons and readable failures). */
export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** RFC 9106 §5.3 — Argon2id test vector (version 0x13, with secret and associated
 * data). Inputs are fill bytes exactly as the RFC lists them. */
export const RFC9106_ARGON2ID_VECTOR = {
  name: 'RFC 9106 §5.3 Argon2id',
  version: 0x13,
  memoryKiB: 32,
  passes: 3,
  parallelism: 4,
  tagLength: 32,
  password: new Uint8Array(32).fill(0x01),
  salt: new Uint8Array(16).fill(0x02),
  secret: new Uint8Array(8).fill(0x03),
  associatedData: new Uint8Array(12).fill(0x04),
  tag: hexBytes(
    '0d 64 0d f5 8d 78 76 6c 08 c0 37 a3 4a 8b 53 c9 d0 1e f0 45 2d 75 b6 5e b5 25 20 e9 6b 01 e6 59',
  ),
} as const;

/** Synthetic salt shared by the SEC-001 vectors: bytes 0x00..0x0f. */
const SEC001_SALT = hexBytes('00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f');

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

export interface Sec001Vector {
  name: string;
  /** Password bytes as the library receives them (UTF-8 of the NFC form). */
  password: Uint8Array;
  salt: Uint8Array;
  /** Expected 32-byte output, frozen from the server binding. */
  tag: Uint8Array;
}

/** SEC-001 vectors — exact KDF_PARAMS (Argon2id v1.3, m=64 MiB, t=3, p=4, 32 B),
 * no secret, no associated data: the shape the application actually uses. */
export const SEC001_VECTORS: readonly Sec001Vector[] = [
  {
    name: 'ascii',
    password: utf8('pm-v1 synthetic conformance vector 1'),
    salt: SEC001_SALT,
    tag: hexBytes(
      '98 cd 0f aa d1 e1 c2 e6 63 2e db df 81 86 0a 09 6b 98 b4 f5 b8 84 5b 36 81 64 0e 4b f8 a1 7c f0',
    ),
  },
  {
    // Multi-byte UTF-8 (2-, 3- and 4-byte sequences): catches any layer that
    // passes a character count instead of a byte count.
    name: 'utf8-nfc',
    password: utf8('pm-v1 synth\u00e9tique \u00e7\u00fc \u65e5\u672c \u{1F511} vector 2'.normalize('NFC')),
    salt: SEC001_SALT,
    tag: hexBytes(
      '76 c4 e8 34 50 5e a1 06 f4 21 77 e4 21 6f 80 46 4b 79 2f 35 26 88 2b 7c 9b 60 19 fd a1 29 86 cf',
    ),
  },
];
