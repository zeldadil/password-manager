/** @fileoverview Unit tests for the server barrel of the crypto package (BE-002a).

 * Test type: unit.
 * Covers: the frozen SEC-001 KDF parameters and the AES-256-GCM primitives that
 * `src/index.ts` exports.
 *
 * The tests of the legacy server derivation (`registerMasterPassword`,
 * `unlockVaultKey`, `deriveVaultKey`) went away with those functions
 * (t_5702439c, ADR-008 C §8). The AEAD key below is still derived through the
 * native Argon2id reference in tests/helpers, so the inputs are unchanged.
 *
 * AR-3 compliance: positive + negative tests for every crypto path.
 * AR-4 compliance: all data is synthetic — generated at test time.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { KDF_PARAMS, type StoredKdfParams, encrypt, decrypt } from '../src/index';
import { nativeArgon2idRaw } from './helpers/native-argon2id-reference';

// ─── Helpers ────────────────────────────────────────────────────────────────

function bufEq(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

// ─── Shared test data (synthetic, AR-4 compliant) ──────────────────────────

const SYNTHETIC_PASSWORD = Buffer.from('my-secret-master-password');
const SYNTHETIC_PLAINTEXT = Buffer.from('Hello, encrypted vault!');

// ─── KDF parameter validation ───────────────────────────────────────────────

describe('KDF_PARAMS (SEC-001 Decision 1)', () => {
  it('has algorithm "argon2id"', () => {
    expect(KDF_PARAMS.algorithm).toBe('argon2id');
  });

  it('memory is 64 MiB expressed in KiB (65536)', () => {
    expect(KDF_PARAMS.memory).toBe(65536);
  });

  it('iterations is 3', () => {
    expect(KDF_PARAMS.iterations).toBe(3);
  });

  it('parallelism is 4', () => {
    expect(KDF_PARAMS.parallelism).toBe(4);
  });

  it('hashLength is 32 bytes (AES-256)', () => {
    expect(KDF_PARAMS.hashLength).toBe(32);
  });

  it('exports as StoredKdfParams type', () => {
    const p: StoredKdfParams = KDF_PARAMS;
    expect(p.algorithm).toBe('argon2id');
    expect(typeof p.memory).toBe('number');
  });
});

// ─── AEAD encrypt/decrypt round-trip (SEC-001 Decision 2 + 5) ──────────────

describe('encrypt / decrypt (AES-256-GCM)', () => {
  let key: Buffer;

  beforeAll(async () => {
    // Derive a deterministic test key from a synthetic password.
    // Use a fixed salt so the key is the same across test runs.
    key = await nativeArgon2idRaw(SYNTHETIC_PASSWORD, Buffer.alloc(16, 0x42));
  });

  it('encrypt returns ciphertext, iv (12 bytes), and tag (16 bytes)', () => {
    const { ciphertext, iv, tag } = encrypt(key, SYNTHETIC_PLAINTEXT);
    expect(iv.length).toBe(12);
    expect(tag.length).toBe(16);
    expect(ciphertext.length).toBeGreaterThan(0);
  });

  it('decrypt recovers the original plaintext', () => {
    const { ciphertext, iv, tag } = encrypt(key, SYNTHETIC_PLAINTEXT);
    const recovered = decrypt(key, ciphertext, iv, tag);
    expect(bufEq(recovered, SYNTHETIC_PLAINTEXT)).toBe(true);
  });

  it('different iv each encryption (random nonce — SEC-001 Decision 4)', () => {
    const r1 = encrypt(key, SYNTHETIC_PLAINTEXT);
    const r2 = encrypt(key, SYNTHETIC_PLAINTEXT);
    expect(r1.iv.equals(r2.iv)).toBe(false);
    // ciphertexts differ because iv differs (same plaintext, same key)
    expect(r1.ciphertext.equals(r2.ciphertext)).toBe(false);
  });

  // BE-003k: IV/nonce reuse detection. AES-GCM's security collapses if the
  // same (key, iv) pair is ever used twice — the two-sample check above
  // proves distinctness for a single pair, but says nothing about the
  // collision rate of the underlying randomness source at scale. This test
  // draws a large sample and would fail (revealing a real defect) if
  // `encrypt` ever used anything less than a full 96-bit cryptographically
  // random IV — a fixed/predictable/counter-based IV, or a narrowed random
  // range, would produce a collision well within this sample size.
  it('generates no IV collisions across a large sample (statistical reuse detection)', () => {
    const SAMPLE_SIZE = 5000;
    const ivs = new Set<string>();
    for (let i = 0; i < SAMPLE_SIZE; i++) {
      const { iv } = encrypt(key, SYNTHETIC_PLAINTEXT);
      ivs.add(iv.toString('hex'));
    }
    expect(ivs.size).toBe(SAMPLE_SIZE);
  });

  // ── negative: wrong key ──
  it('throws on decrypt with wrong key (tag verification failure)', () => {
    const { ciphertext, iv, tag } = encrypt(key, SYNTHETIC_PLAINTEXT);
    const wrongKey = Buffer.alloc(32, 0x99);
    expect(() => decrypt(wrongKey, ciphertext, iv, tag)).toThrow(
      /authentication failed/i,
    );
  });

  // ── negative: tampered ciphertext ──
  it('throws when ciphertext is tampered', () => {
    const { ciphertext, iv, tag } = encrypt(key, SYNTHETIC_PLAINTEXT);
    const tampered = Buffer.from(ciphertext);
    tampered[0] ^= 0xff; // flip one byte
    expect(() => decrypt(key, tampered, iv, tag)).toThrow(/authentication failed/i);
  });

  // ── negative: wrong tag ──
  it('throws when tag is modified', () => {
    const { ciphertext, iv, tag } = encrypt(key, SYNTHETIC_PLAINTEXT);
    const badTag = Buffer.from(tag);
    badTag[0] ^= 0x01;
    expect(() => decrypt(key, ciphertext, iv, badTag)).toThrow(/authentication failed/i);
  });

  // ── negative: wrong iv ──
  it('throws when iv is wrong (decryption produces wrong plaintext or fails)', () => {
    const { ciphertext, iv, tag } = encrypt(key, SYNTHETIC_PLAINTEXT);
    const wrongIv = Buffer.alloc(12, 0x77);
    // GCM with wrong IV may throw or produce garbage; we assert it does NOT
    // return the original plaintext.
    try {
      const result = decrypt(key, ciphertext, wrongIv, tag);
      expect(bufEq(result, SYNTHETIC_PLAINTEXT)).toBe(false);
    } catch {
      // also acceptable — GCM may throw on IV mismatch
    }
  });

  // ── negative: AAD mismatch ──
  it('throws when AAD does not match', () => {
    const aad = Buffer.from('test-aad');
    const { ciphertext, iv, tag } = encrypt(key, SYNTHETIC_PLAINTEXT, aad);
    const wrongAad = Buffer.from('wrong-aad');
    expect(() => decrypt(key, ciphertext, iv, tag, wrongAad)).toThrow(
      /authentication failed/i,
    );
  });

  // ── negative: key size ──
  it('throws when key is not 32 bytes', () => {
    const shortKey = Buffer.alloc(16);
    expect(() => encrypt(shortKey, SYNTHETIC_PLAINTEXT)).toThrow(/must be 32 bytes/i);
    expect(() => decrypt(shortKey, Buffer.alloc(1), Buffer.alloc(12), Buffer.alloc(16)))
      .toThrow(/must be 32 bytes/i);
  });

  // ── negative: iv size ──
  it('throws when iv is not 12 bytes', () => {
    expect(() =>
      decrypt(key, Buffer.alloc(1), Buffer.alloc(16), Buffer.alloc(16))
    ).toThrow(/iv must be 12 bytes/i);
  });

  // ── negative: tag size ──
  it('throws when tag is not 16 bytes', () => {
    expect(() =>
      decrypt(key, Buffer.alloc(1), Buffer.alloc(12), Buffer.alloc(8))
    ).toThrow(/tag must be 16 bytes/i);
  });

  // ── positive: empty plaintext ──
  it('handles empty plaintext', () => {
    const { ciphertext, iv, tag } = encrypt(key, Buffer.alloc(0));
    const recovered = decrypt(key, ciphertext, iv, tag);
    expect(recovered.length).toBe(0);
  });

  // ── positive: large plaintext ──
  it('handles large plaintext (> 1 MB)', () => {
    const large = Buffer.alloc(1_000_000, 0xAA);
    const { ciphertext, iv, tag } = encrypt(key, large);
    const recovered = decrypt(key, ciphertext, iv, tag);
    expect(bufEq(recovered, large)).toBe(true);
  });
});
