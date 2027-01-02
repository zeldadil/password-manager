/** @fileoverview Unit tests — pm-v1 client derivation (t_7a8b2791).
 *
 * Normative reference: architecture/adr/ADR-008-auth-protocol-pm-v1.md, Part A §1,
 * §2.1, §3.2 and Part C §1/§5 (C overrides A).
 *
 * Card AC3 coverage:
 *   - RFC 5869 test case 1 for HKDF ...................... "HKDF-SHA256 — RFC 5869"
 *   - frozen reference vector (password, salt, verifier_secret → vaultKey, authProof)
 *                                                    ........ "reference vector"
 *   - NFC and NFD password give the same keys ............ "Unicode normalization"
 *     (NFC is also pinned against NFKC with U+FB01, which only NFKC folds)
 *   - no key exported in clear outside the functions ..... "key confinement"
 *
 * AR-3: positive + negative tests. AR-4: public RFC vector + synthetic inputs only;
 * nothing derived is printed (assertions compare hex strings, never log them).
 */

import { describe, it, expect, vi } from 'vitest';
import argon2Browser from 'argon2-browser';
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import * as client from '../src/client-derivation';
import {
  PM_V1_INFO_AUTH_VERIFIER,
  PM_V1_INFO_VAULT_ENCRYPTION_KEY,
  PM_V1_SIZES,
  deriveClientKeys,
  encodeMasterPassword,
  hkdfSha256,
  unwrapVaultKey,
  wrapVaultKey,
  type ClientCryptoKey,
  type WrappedVaultKey,
} from '../src/client-derivation';
import { KDF_PARAMS } from '../src/index';
import { nativeArgon2idRaw } from './helpers/native-argon2id-reference';
import { SEC001_VECTORS, toHex } from './vectors/argon2id-vectors';
import { PM_V1_REFERENCE as REF, RFC5869_CASE_1 } from './vectors/pm-v1-client-vectors';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, '..');
const subtle = globalThis.crypto.subtle;

// One full Argon2id (64 MiB, t=3, p=4) in single-threaded WASM per derivation.
const KDF_TIMEOUT = 60_000;

const utf8 = (s: string) => new TextEncoder().encode(s);

/** Independent (server-binding + node:crypto) AES-256-GCM wrap under raw key bytes. */
function nodeWrap(keyBytes: Uint8Array, plaintext: Uint8Array): WrappedVaultKey {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyBytes, iv, { authTagLength: 16 });
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return { vaultKeyEncrypted: ct, vaultKeyIv: iv, vaultKeyTag: c.getAuthTag() };
}

/** Independent AES-256-GCM unwrap under raw key bytes; throws on any tampering. */
function nodeUnwrap(keyBytes: Uint8Array, w: WrappedVaultKey): Buffer {
  const d = createDecipheriv('aes-256-gcm', keyBytes, w.vaultKeyIv, { authTagLength: 16 });
  d.setAuthTag(w.vaultKeyTag);
  return Buffer.concat([d.update(w.vaultKeyEncrypted), d.final()]);
}

function flipBit(b: Uint8Array, index = 0): Uint8Array {
  const out = new Uint8Array(b);
  out[index] ^= 0x01;
  return out;
}

/** Deterministic synthetic 32-byte "vault key" plaintext (bytes 0x40..0x5f). */
const PLAINTEXT_VAULT_KEY = Uint8Array.from({ length: 32 }, (_, i) => 0x40 + i);

// Shared derivations (each one is a full Argon2id run).
let refKeysPromise: Promise<client.ClientKeys> | undefined;
const refKeys = () => (refKeysPromise ??= deriveClientKeys(REF.passphraseNfc, REF.salt, REF.verifierBytes));

// ─── Frozen constants ───────────────────────────────────────────────────────

describe('pm-v1 frozen constants (A §1.2, §1.4, §2.1)', () => {
  it('info strings are byte-exact ASCII with the pm-v1/ prefix, no trailing NUL', () => {
    expect(PM_V1_INFO_VAULT_ENCRYPTION_KEY).toBe('pm-v1/vault-encryption-key');
    expect(PM_V1_INFO_AUTH_VERIFIER).toBe('pm-v1/auth-verifier');
    for (const s of [PM_V1_INFO_VAULT_ENCRYPTION_KEY, PM_V1_INFO_AUTH_VERIFIER]) {
      expect(s.startsWith('pm-v1/')).toBe(true);
      expect(/^[\x21-\x7e]+$/.test(s)).toBe(true);
      expect(utf8(s).length).toBe(s.length);
    }
  });

  it('the two info strings are distinct', () => {
    expect(PM_V1_INFO_VAULT_ENCRYPTION_KEY).not.toBe(PM_V1_INFO_AUTH_VERIFIER);
  });

  it('wire sizes match A §2.1 and are frozen', () => {
    expect(PM_V1_SIZES).toEqual({ salt: 16, verifierSecret: 32, authProof: 32, vaultKey: 32, vaultKeyIv: 12, vaultKeyTag: 16 });
    expect(Object.isFrozen(PM_V1_SIZES)).toBe(true);
  });

  it('KDF_PARAMS are imported from kdf-params.ts, never re-typed in the client module', () => {
    const src = readFileSync(path.join(pkgRoot, 'src/client-derivation.ts'), 'utf8');
    expect(src).toMatch(/import \{ KDF_PARAMS \} from '\.\/kdf-params';/);
    expect(src).not.toMatch(/\b65536\b/);
    expect(src).toMatch(/KDF_PARAMS\.memory/);
    expect(src).toMatch(/KDF_PARAMS\.iterations/);
    expect(src).toMatch(/KDF_PARAMS\.parallelism/);
    expect(src).toMatch(/KDF_PARAMS\.hashLength/);
  });
});

// ─── HKDF ───────────────────────────────────────────────────────────────────

describe('HKDF-SHA256 — RFC 5869 Appendix A.1, test case 1', () => {
  it('hkdfSha256 (WebCrypto) gives the published OKM', async () => {
    // `info` destructured: the synthetic-data scanner reads `<x>.info` as a real TLD.
    const { info: infoBytes, ...v } = RFC5869_CASE_1;
    const okm = await hkdfSha256(v.ikm, v.salt, infoBytes, v.length);
    expect(okm.length).toBe(42);
    expect(toHex(okm)).toBe(toHex(v.okm));
  });

  it('the published OKM is also what node:crypto hkdfSync gives (vector transcribed correctly)', () => {
    // `info` destructured: the synthetic-data scanner reads `<x>.info` as a real TLD.
    const { info: infoBytes, ...v } = RFC5869_CASE_1;
    expect(toHex(new Uint8Array(hkdfSync('sha256', v.ikm, v.salt, infoBytes, v.length)))).toBe(toHex(v.okm));
  });

  it('negative: a changed info byte or salt byte changes the OKM', async () => {
    // `info` destructured: the synthetic-data scanner reads `<x>.info` as a real TLD.
    const { info: infoBytes, ...v } = RFC5869_CASE_1;
    expect(toHex(await hkdfSha256(v.ikm, v.salt, flipBit(infoBytes), v.length))).not.toBe(toHex(v.okm));
    expect(toHex(await hkdfSha256(v.ikm, flipBit(v.salt), infoBytes, v.length))).not.toBe(toHex(v.okm));
  });

  it('negative: invalid arguments are rejected', async () => {
    // `info` destructured: the synthetic-data scanner reads `<x>.info` as a real TLD.
    const { info: infoBytes, ...v } = RFC5869_CASE_1;
    await expect(hkdfSha256(v.ikm, v.salt, infoBytes, 0)).rejects.toThrow(RangeError);
    await expect(hkdfSha256(v.ikm, v.salt, infoBytes, 255 * 32 + 1)).rejects.toThrow(RangeError);
    await expect(hkdfSha256('x' as unknown as Uint8Array, v.salt, infoBytes, 32)).rejects.toThrow(TypeError);
  });
});

// ─── Argon2id step (argon2-browser in Node) ─────────────────────────────────

describe('Argon2id step — argon2-browser 1.18.0 under Node matches the server binding', () => {
  for (const v of SEC001_VECTORS) {
    it(`SEC-001 vector "${v.name}"`, async () => {
      const { hash } = await argon2Browser.hash({
        pass: v.password, salt: v.salt, time: KDF_PARAMS.iterations, mem: KDF_PARAMS.memory,
        parallelism: KDF_PARAMS.parallelism, hashLen: KDF_PARAMS.hashLength, type: argon2Browser.ArgonType.Argon2id,
      });
      expect(toHex(hash)).toBe(toHex(v.tag));
    }, KDF_TIMEOUT);
  }
});

// ─── Reference vector ───────────────────────────────────────────────────────

describe('reference vector (password, salt, verifier_secret → vaultKey, authProof)', () => {
  it('the frozen values are reproduced by an independent implementation (argon2 + node:crypto)', async () => {
    const a = await nativeArgon2idRaw(Buffer.from(REF.passphraseNfc, 'utf8'), Buffer.from(REF.salt));
    expect(toHex(a)).toBe(toHex(REF.argon2Output));
    const vk = new Uint8Array(hkdfSync('sha256', a, REF.salt, 'pm-v1/vault-encryption-key', 32));
    expect(toHex(vk)).toBe(toHex(REF.vaultKey));
    const avk = new Uint8Array(hkdfSync('sha256', a, REF.salt, 'pm-v1/auth-verifier', 32));
    const proof = createHmac('sha256', avk).update(REF.verifierBytes).digest();
    expect(toHex(proof)).toBe(toHex(REF.authProof));
    // Key separation: the two HKDF outputs differ.
    expect(toHex(avk)).not.toBe(toHex(vk));
  }, KDF_TIMEOUT);

  it('deriveClientKeys gives the frozen authProof (32 bytes)', async () => {
    const { authProof } = await refKeys();
    expect(authProof).toBeInstanceOf(Uint8Array);
    expect(authProof.length).toBe(PM_V1_SIZES.authProof);
    expect(toHex(authProof)).toBe(toHex(REF.authProof));
  }, KDF_TIMEOUT);

  it('deriveClientKeys gives the frozen vaultKey: its wrap opens under the frozen key bytes', async () => {
    const { vaultKey } = await refKeys();
    const wrapped = await wrapVaultKey(vaultKey, PLAINTEXT_VAULT_KEY);
    expect(toHex(nodeUnwrap(REF.vaultKey, wrapped))).toBe(toHex(PLAINTEXT_VAULT_KEY));
  }, KDF_TIMEOUT);

  it('deriveClientKeys gives the frozen vaultKey: it unwraps a record sealed under the frozen key bytes', async () => {
    const { vaultKey } = await refKeys();
    const unwrapped = await unwrapVaultKey(vaultKey, nodeWrap(REF.vaultKey, PLAINTEXT_VAULT_KEY));
    // Prove the unwrapped key IS the plaintext vault key without exporting it:
    // encrypt with it in WebCrypto, decrypt with the known bytes in node:crypto.
    const iv = randomBytes(12);
    const sealed = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, unwrapped, utf8('probe')));
    const d = createDecipheriv('aes-256-gcm', PLAINTEXT_VAULT_KEY, iv, { authTagLength: 16 });
    d.setAuthTag(sealed.slice(-16));
    expect(Buffer.concat([d.update(sealed.slice(0, -16)), d.final()]).toString()).toBe('probe');
  }, KDF_TIMEOUT);

  it('negative: another password gives another authProof, and its vaultKey cannot unwrap', async () => {
    const other = await deriveClientKeys(`${REF.passphraseNfc}!`, REF.salt, REF.verifierBytes);
    expect(toHex(other.authProof)).not.toBe(toHex(REF.authProof));
    await expect(unwrapVaultKey(other.vaultKey, nodeWrap(REF.vaultKey, PLAINTEXT_VAULT_KEY))).rejects.toThrow(
      'pm-v1: vault key unwrap failed',
    );
  }, KDF_TIMEOUT);

  it('negative: another verifier_secret gives another authProof (same password and salt)', async () => {
    const other = await deriveClientKeys(REF.passphraseNfc, REF.salt, flipBit(REF.verifierBytes, 31));
    expect(toHex(other.authProof)).not.toBe(toHex(REF.authProof));
  }, KDF_TIMEOUT);

  it('negative: wrong-size salt or verifier_secret is rejected before any derivation', async () => {
    await expect(deriveClientKeys(REF.passphraseNfc, REF.salt.slice(0, 15), REF.verifierBytes)).rejects.toThrow(RangeError);
    await expect(deriveClientKeys(REF.passphraseNfc, new Uint8Array(32), REF.verifierBytes)).rejects.toThrow(RangeError);
    await expect(deriveClientKeys(REF.passphraseNfc, REF.salt, REF.verifierBytes.slice(1))).rejects.toThrow(RangeError);
    await expect(deriveClientKeys(REF.passphraseNfc, Array.from(REF.salt) as unknown as Uint8Array, REF.verifierBytes))
      .rejects.toThrow(TypeError);
    await expect(deriveClientKeys(42 as unknown as string, REF.salt, REF.verifierBytes)).rejects.toThrow(TypeError);
  });
});

// ─── Unicode normalization ──────────────────────────────────────────────────

describe('Unicode normalization (ADR-008 C §1 — NFC before Argon2id)', () => {
  it('the vector password really has distinct NFC and NFD forms', () => {
    expect(REF.passphraseNfd).not.toBe(REF.passphraseNfc);
    expect(toHex(utf8(REF.passphraseNfd))).not.toBe(toHex(utf8(REF.passphraseNfc)));
  });

  it('encodeMasterPassword maps NFC and NFD to the same UTF-8 bytes (the NFC ones)', () => {
    expect(toHex(encodeMasterPassword(REF.passphraseNfd))).toBe(toHex(utf8(REF.passphraseNfc)));
    expect(toHex(encodeMasterPassword(REF.passphraseNfc))).toBe(toHex(utf8(REF.passphraseNfc)));
  });

  it('NFD password derives the same authProof and the same vaultKey as NFC', async () => {
    const nfd = await deriveClientKeys(REF.passphraseNfd, REF.salt, REF.verifierBytes);
    expect(toHex(nfd.authProof)).toBe(toHex(REF.authProof));
    const wrappedByNfc = await wrapVaultKey((await refKeys()).vaultKey, PLAINTEXT_VAULT_KEY);
    await expect(unwrapVaultKey(nfd.vaultKey, wrappedByNfc)).resolves.toBeDefined();
    expect(toHex(nodeUnwrap(REF.vaultKey, await wrapVaultKey(nfd.vaultKey, PLAINTEXT_VAULT_KEY)))).toBe(
      toHex(PLAINTEXT_VAULT_KEY),
    );
  }, KDF_TIMEOUT);

  it('negative control: Argon2id over the raw (un-normalized) NFD bytes gives a different IKM', async () => {
    const raw = await nativeArgon2idRaw(Buffer.from(REF.passphraseNfd, 'utf8'), Buffer.from(REF.salt));
    expect(toHex(raw)).not.toBe(toHex(REF.argon2Output));
  }, KDF_TIMEOUT);

  // Pins NFC against its nearest alternative, NFKC (A §1.4). U+FB01 LATIN SMALL
  // LIGATURE FI is kept by NFC and turned into "fi" by NFKC. The combining acute
  // (e + U+0301) is composed by both, so only the ligature tells them apart.
  const COMPAT_PASSPHRASE = 'pm-v1 synthetic compat \ufb01 cafe\u0301';
  const COMPAT_SALT = REF.salt;

  it('the compatibility password has distinct NFC and NFKC forms (U+FB01 survives NFC only)', () => {
    const nfc = COMPAT_PASSPHRASE.normalize('NFC');
    const nfkc = COMPAT_PASSPHRASE.normalize('NFKC');
    expect(nfc).toContain('\ufb01');
    expect(nfkc).not.toContain('\ufb01');
    expect(nfkc).toContain(' fi ');
    expect(toHex(utf8(nfc))).not.toBe(toHex(utf8(nfkc)));
  });

  it('encodeMasterPassword keeps U+FB01 (bytes ef ac 81): NFC, not NFKC', () => {
    const encoded = encodeMasterPassword(COMPAT_PASSPHRASE);
    expect(toHex(encoded)).toBe(toHex(utf8(COMPAT_PASSPHRASE.normalize('NFC'))));
    expect(toHex(encoded)).not.toBe(toHex(utf8(COMPAT_PASSPHRASE.normalize('NFKC'))));
    expect(toHex(encoded)).toContain('efac81');
  });

  it('deriveClientKeys over a U+FB01 password matches the NFC bytes, not the NFKC bytes (independent path)', async () => {
    const independentProof = async (s: string) => {
      const a = await nativeArgon2idRaw(Buffer.from(s, 'utf8'), Buffer.from(COMPAT_SALT));
      const avk = hkdfSync('sha256', a, COMPAT_SALT, 'pm-v1/auth-verifier', 32);
      return toHex(createHmac('sha256', Buffer.from(avk)).update(REF.verifierBytes).digest());
    };
    const { authProof } = await deriveClientKeys(COMPAT_PASSPHRASE, COMPAT_SALT, REF.verifierBytes);
    const nfcProof = await independentProof(COMPAT_PASSPHRASE.normalize('NFC'));
    const nfkcProof = await independentProof(COMPAT_PASSPHRASE.normalize('NFKC'));
    expect(nfcProof).not.toBe(nfkcProof);
    expect(toHex(authProof)).toBe(nfcProof);
    expect(toHex(authProof)).not.toBe(nfkcProof);
  }, KDF_TIMEOUT);
});

// ─── Vault-key wrap ─────────────────────────────────────────────────────────

describe('wrapVaultKey / unwrapVaultKey — AES-256-GCM (A §2.1, §3.2)', () => {
  // A fast, non-Argon2 test key (independent of the derivation) for the AEAD cases.
  const kekBytes = Uint8Array.from({ length: 32 }, (_, i) => 0x60 + i);
  const kek = () =>
    subtle.importKey('raw', kekBytes, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'unwrapKey']);

  it('produces a 32-byte ciphertext, a 12-byte IV and a 16-byte tag, openable by node:crypto', async () => {
    const w = await wrapVaultKey(await kek(), PLAINTEXT_VAULT_KEY);
    expect(w.vaultKeyEncrypted.length).toBe(32);
    expect(w.vaultKeyIv.length).toBe(12);
    expect(w.vaultKeyTag.length).toBe(16);
    expect(toHex(nodeUnwrap(kekBytes, w))).toBe(toHex(PLAINTEXT_VAULT_KEY));
    expect(toHex(w.vaultKeyEncrypted)).not.toBe(toHex(PLAINTEXT_VAULT_KEY));
  });

  it('uses a fresh random IV on every wrap', async () => {
    const k = await kek();
    const ivs = new Set<string>();
    for (let i = 0; i < 16; i++) ivs.add(toHex((await wrapVaultKey(k, PLAINTEXT_VAULT_KEY)).vaultKeyIv));
    expect(ivs.size).toBe(16);
  });

  it('does not modify the caller plaintext buffer', async () => {
    const pt = new Uint8Array(PLAINTEXT_VAULT_KEY);
    await wrapVaultKey(await kek(), pt);
    expect(toHex(pt)).toBe(toHex(PLAINTEXT_VAULT_KEY));
  });

  it('round-trips: unwrap(wrap(k)) is a usable AES-GCM key equal to the plaintext', async () => {
    const k = await kek();
    const unwrapped = await unwrapVaultKey(k, await wrapVaultKey(k, PLAINTEXT_VAULT_KEY));
    const iv = randomBytes(12);
    const sealed = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, unwrapped, utf8('round-trip')));
    const opened = await subtle.decrypt({ name: 'AES-GCM', iv }, unwrapped, sealed);
    expect(new TextDecoder().decode(opened)).toBe('round-trip');
    const d = createDecipheriv('aes-256-gcm', PLAINTEXT_VAULT_KEY, iv, { authTagLength: 16 });
    d.setAuthTag(sealed.slice(-16));
    expect(Buffer.concat([d.update(sealed.slice(0, -16)), d.final()]).toString()).toBe('round-trip');
  });

  it('negative: an altered tag is rejected (every byte position)', async () => {
    const k = await kek();
    const w = await wrapVaultKey(k, PLAINTEXT_VAULT_KEY);
    for (let i = 0; i < 16; i++) {
      await expect(unwrapVaultKey(k, { ...w, vaultKeyTag: flipBit(w.vaultKeyTag, i) })).rejects.toThrow(
        'pm-v1: vault key unwrap failed',
      );
    }
  });

  it('negative: an altered ciphertext is rejected (every byte position)', async () => {
    const k = await kek();
    const w = await wrapVaultKey(k, PLAINTEXT_VAULT_KEY);
    for (let i = 0; i < 32; i++) {
      await expect(unwrapVaultKey(k, { ...w, vaultKeyEncrypted: flipBit(w.vaultKeyEncrypted, i) })).rejects.toThrow(
        'pm-v1: vault key unwrap failed',
      );
    }
  });

  it('negative: an altered IV or a wrong key is rejected', async () => {
    const k = await kek();
    const w = await wrapVaultKey(k, PLAINTEXT_VAULT_KEY);
    await expect(unwrapVaultKey(k, { ...w, vaultKeyIv: flipBit(w.vaultKeyIv) })).rejects.toThrow('unwrap failed');
    const otherKey = await subtle.importKey('raw', flipBit(kekBytes), { name: 'AES-GCM' }, false, ['unwrapKey']);
    await expect(unwrapVaultKey(otherKey, w)).rejects.toThrow('unwrap failed');
  });

  it('negative: the unwrap error is opaque (no WebCrypto cause attached)', async () => {
    const k = await kek();
    const w = await wrapVaultKey(k, PLAINTEXT_VAULT_KEY);
    const err = await unwrapVaultKey(k, { ...w, vaultKeyTag: flipBit(w.vaultKeyTag) }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('pm-v1: vault key unwrap failed');
    expect((err as Error).cause).toBeUndefined();
  });

  it('negative: wrong sizes are rejected (truncated tag, short IV, non-32-byte key)', async () => {
    const k = await kek();
    const w = await wrapVaultKey(k, PLAINTEXT_VAULT_KEY);
    await expect(unwrapVaultKey(k, { ...w, vaultKeyTag: w.vaultKeyTag.slice(0, 12) })).rejects.toThrow(RangeError);
    await expect(unwrapVaultKey(k, { ...w, vaultKeyIv: w.vaultKeyIv.slice(0, 8) })).rejects.toThrow(RangeError);
    await expect(unwrapVaultKey(k, { ...w, vaultKeyEncrypted: w.vaultKeyEncrypted.slice(1) })).rejects.toThrow(RangeError);
    await expect(wrapVaultKey(k, PLAINTEXT_VAULT_KEY.slice(0, 16))).rejects.toThrow(RangeError);
    await expect(wrapVaultKey(k, new Uint8Array(33))).rejects.toThrow(RangeError);
  });
});

// ─── Vault-key re-wrap (ADR-008 B §2; architect decision on t_a2cc6e9c) ─────

describe('rewrapVaultKey — AES-256-GCM decrypt (old key) then encrypt (new key), B §2', () => {
  // Fast, non-Argon2 test keys with the usages deriveClientKeys gives `vaultKey`.
  const oldKekBytes = Uint8Array.from({ length: 32 }, (_, i) => 0x60 + i);
  const newKekBytes = Uint8Array.from({ length: 32 }, (_, i) => 0xa0 + i);
  const kek = (bytes: Uint8Array) =>
    subtle.importKey('raw', bytes, { name: 'AES-GCM', length: 256 }, false, ['decrypt', 'encrypt', 'unwrapKey']);

  it('round trip: unwrap with the NEW key gives the same functional vault key', async () => {
    const oldKek = await kek(oldKekBytes);
    const newKek = await kek(newKekBytes);
    const before = await wrapVaultKey(oldKek, PLAINTEXT_VAULT_KEY);
    const after = await client.rewrapVaultKey(oldKek, newKek, before);

    expect(after.vaultKeyEncrypted.length).toBe(32);
    expect(after.vaultKeyIv.length).toBe(12);
    expect(after.vaultKeyTag.length).toBe(16);
    // Independent check: node:crypto opens the new record under the new key bytes.
    expect(toHex(nodeUnwrap(newKekBytes, after))).toBe(toHex(PLAINTEXT_VAULT_KEY));

    // Functional check: the key unwrapped after rotation decrypts what the key
    // unwrapped before rotation encrypted.
    const keyBefore = await unwrapVaultKey(oldKek, before);
    const keyAfter = await unwrapVaultKey(newKek, after);
    const iv = randomBytes(12);
    const sealed = await subtle.encrypt({ name: 'AES-GCM', iv }, keyBefore, utf8('rewrap probe'));
    const opened = await subtle.decrypt({ name: 'AES-GCM', iv }, keyAfter, sealed);
    expect(new TextDecoder().decode(opened)).toBe('rewrap probe');
  });

  it('negative: the OLD key is refused after rotation', async () => {
    const oldKek = await kek(oldKekBytes);
    const after = await client.rewrapVaultKey(oldKek, await kek(newKekBytes), await wrapVaultKey(oldKek, PLAINTEXT_VAULT_KEY));
    await expect(unwrapVaultKey(oldKek, after)).rejects.toThrow('pm-v1: vault key unwrap failed');
    expect(() => nodeUnwrap(oldKekBytes, after)).toThrow();
  });

  it('negative: an altered tag (every byte position) is refused with one opaque error', async () => {
    const oldKek = await kek(oldKekBytes);
    const newKek = await kek(newKekBytes);
    const w = await wrapVaultKey(oldKek, PLAINTEXT_VAULT_KEY);
    for (let i = 0; i < 16; i++) {
      const err = await client
        .rewrapVaultKey(oldKek, newKek, { ...w, vaultKeyTag: flipBit(w.vaultKeyTag, i) })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toBe('pm-v1: vault key rewrap failed');
      expect((err as Error).cause).toBeUndefined();
    }
  });

  it('negative: an altered ciphertext or IV, or a wrong old key, is refused', async () => {
    const oldKek = await kek(oldKekBytes);
    const newKek = await kek(newKekBytes);
    const w = await wrapVaultKey(oldKek, PLAINTEXT_VAULT_KEY);
    await expect(
      client.rewrapVaultKey(oldKek, newKek, { ...w, vaultKeyEncrypted: flipBit(w.vaultKeyEncrypted, 5) }),
    ).rejects.toThrow('pm-v1: vault key rewrap failed');
    await expect(client.rewrapVaultKey(oldKek, newKek, { ...w, vaultKeyIv: flipBit(w.vaultKeyIv) })).rejects.toThrow(
      'pm-v1: vault key rewrap failed',
    );
    await expect(client.rewrapVaultKey(newKek, newKek, w)).rejects.toThrow('pm-v1: vault key rewrap failed');
  });

  it('negative: wrong sizes are rejected before any decryption', async () => {
    const oldKek = await kek(oldKekBytes);
    const newKek = await kek(newKekBytes);
    const w = await wrapVaultKey(oldKek, PLAINTEXT_VAULT_KEY);
    await expect(client.rewrapVaultKey(oldKek, newKek, { ...w, vaultKeyTag: w.vaultKeyTag.slice(0, 12) })).rejects.toThrow(RangeError);
    await expect(client.rewrapVaultKey(oldKek, newKek, { ...w, vaultKeyIv: w.vaultKeyIv.slice(0, 8) })).rejects.toThrow(RangeError);
    await expect(
      client.rewrapVaultKey(oldKek, newKek, { ...w, vaultKeyEncrypted: w.vaultKeyEncrypted.slice(1) }),
    ).rejects.toThrow(RangeError);
  });

  it('uses a fresh random 12-byte IV on every re-wrap', async () => {
    const oldKek = await kek(oldKekBytes);
    const newKek = await kek(newKekBytes);
    const w = await wrapVaultKey(oldKek, PLAINTEXT_VAULT_KEY);
    const ivs = new Set<string>([toHex(w.vaultKeyIv)]);
    for (let i = 0; i < 16; i++) ivs.add(toHex((await client.rewrapVaultKey(oldKek, newKek, w)).vaultKeyIv));
    expect(ivs.size).toBe(17);
  });

  it('zeroes the intermediate plaintext buffer before returning (success and failure)', async () => {
    const oldKek = await kek(oldKekBytes);
    const newKek = await kek(newKekBytes);
    const w = await wrapVaultKey(oldKek, PLAINTEXT_VAULT_KEY);
    const captured: ArrayBuffer[] = [];
    const realDecrypt = subtle.decrypt.bind(subtle);
    const spyDecrypt = vi.spyOn(subtle, 'decrypt').mockImplementation(async (algorithm, key, data) => {
      const out = await realDecrypt(algorithm, key, data);
      captured.push(out);
      return out;
    });
    try {
      // Success path: the buffer WebCrypto handed back holds zeros afterwards.
      await client.rewrapVaultKey(oldKek, newKek, w);
      expect(captured).toHaveLength(1);
      expect([...new Uint8Array(captured[0])].every((b) => b === 0)).toBe(true);

      // Failure after decryption (encrypt rejects): still zeroed.
      const spyEncrypt = vi.spyOn(subtle, 'encrypt').mockRejectedValueOnce(new Error('synthetic failure'));
      await expect(client.rewrapVaultKey(oldKek, newKek, w)).rejects.toThrow('pm-v1: vault key rewrap failed');
      expect(captured).toHaveLength(2);
      expect([...new Uint8Array(captured[1])].every((b) => b === 0)).toBe(true);
      spyEncrypt.mockRestore();
    } finally {
      spyDecrypt.mockRestore();
    }
  });

  it('does not modify the caller record', async () => {
    const oldKek = await kek(oldKekBytes);
    const w = await wrapVaultKey(oldKek, PLAINTEXT_VAULT_KEY);
    const snapshot = [toHex(w.vaultKeyEncrypted), toHex(w.vaultKeyIv), toHex(w.vaultKeyTag)];
    await client.rewrapVaultKey(oldKek, await kek(newKekBytes), w);
    expect([toHex(w.vaultKeyEncrypted), toHex(w.vaultKeyIv), toHex(w.vaultKeyTag)]).toEqual(snapshot);
  });

  it('works on keys from deriveClientKeys: old password → new password, same salt (B §2)', async () => {
    const oldKeys = await refKeys();
    const newKeys = await deriveClientKeys('rewrap-new-synthetic-passphrase', REF.salt, REF.verifierBytes);
    const before = await wrapVaultKey(oldKeys.vaultKey, PLAINTEXT_VAULT_KEY);
    const after = await client.rewrapVaultKey(oldKeys.vaultKey, newKeys.vaultKey, before);
    const keyAfter = await unwrapVaultKey(newKeys.vaultKey, after);
    expect(keyAfter.extractable).toBe(false);
    await expect(unwrapVaultKey(oldKeys.vaultKey, after)).rejects.toThrow('unwrap failed');
    // Same functional key as before rotation.
    const keyBefore = await unwrapVaultKey(oldKeys.vaultKey, before);
    const iv = randomBytes(12);
    const sealed = await subtle.encrypt({ name: 'AES-GCM', iv }, keyAfter, utf8('derived rewrap'));
    expect(new TextDecoder().decode(await subtle.decrypt({ name: 'AES-GCM', iv }, keyBefore, sealed))).toBe(
      'derived rewrap',
    );
  }, 2 * KDF_TIMEOUT);
});

// ─── Key confinement (AC3 "aucune clé exportée en clair") ───────────────────

describe('key confinement — no derived key leaves the functions in clear', () => {
  it('deriveClientKeys returns only { vaultKey, authProof } — authVerifierKey stays inside', async () => {
    const keys = await refKeys();
    expect(Object.keys(keys).sort()).toEqual(['authProof', 'vaultKey']);
  }, KDF_TIMEOUT);

  it('vaultKey is a non-extractable AES-GCM-256 key and exportKey refuses it', async () => {
    const { vaultKey } = await refKeys();
    expect(vaultKey.extractable).toBe(false);
    expect(vaultKey.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 });
    // 'decrypt' is needed by rewrapVaultKey (B §2, architect decision on t_a2cc6e9c).
    expect([...vaultKey.usages].sort()).toEqual(['decrypt', 'encrypt', 'unwrapKey']);
    await expect(subtle.exportKey('raw', vaultKey)).rejects.toThrow();
    await expect(subtle.exportKey('jwk', vaultKey)).rejects.toThrow();
  }, KDF_TIMEOUT);

  it('the unwrapped vault key is non-extractable and exportKey refuses it', async () => {
    const { vaultKey } = await refKeys();
    const unwrapped: ClientCryptoKey = await unwrapVaultKey(vaultKey, await wrapVaultKey(vaultKey, PLAINTEXT_VAULT_KEY));
    expect(unwrapped.extractable).toBe(false);
    expect([...unwrapped.usages].sort()).toEqual(['decrypt', 'encrypt']);
    await expect(subtle.exportKey('raw', unwrapped)).rejects.toThrow();
  }, KDF_TIMEOUT);

  it('the module surface is exactly the reviewed one (no raw-key getter)', () => {
    // The resource-secret entries come from src/resource-secret.ts (ADR-010, t_daefb0ed),
    // re-exported here because this file is the `@password-manager/crypto/client` entry.
    expect(Object.keys(client).sort()).toEqual([
      'PM_V1_INFO_AUTH_VERIFIER',
      'PM_V1_INFO_VAULT_ENCRYPTION_KEY',
      'PM_V1_RESOURCE_AAD_PREFIX',
      'PM_V1_SIZES',
      'RESOURCE_SECRET_DECRYPTION_FAILED',
      'RESOURCE_SECRET_SIZES',
      'decryptResourceSecret',
      'deriveClientKeys',
      'encodeMasterPassword',
      'encryptResourceSecret',
      'hkdfSha256',
      'rewrapVaultKey',
      'unwrapVaultKey',
      'wrapVaultKey',
    ]);
  });

  it('source review: no exportKey, no extractable key, no logging, no Node-only import', () => {
    const src = readFileSync(path.join(pkgRoot, 'src/client-derivation.ts'), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/exportKey|\bwrapKey\(/);
    expect(code).not.toMatch(/console\./);
    expect(code).not.toMatch(/from 'node:|require\(/);
    expect(code).not.toMatch(/from 'argon2'/);
    // Every importKey / deriveKey / unwrapKey call passes extractable = false.
    const calls = code.match(/\.(importKey|deriveKey|unwrapKey)\([\s\S]*?\);/g) ?? [];
    expect(calls.length).toBe(4);
    for (const c of calls) {
      expect(c).toMatch(/\bfalse\b/);
      expect(c).not.toMatch(/\btrue\b/);
    }
  });

  it('the server barrel (src/index.ts) does not re-export the client derivation (ADR-008 C §8)', async () => {
    const index = await import('../src/index');
    expect(Object.keys(index)).not.toContain('deriveClientKeys');
    expect(Object.keys(index)).not.toContain('wrapVaultKey');
  });

  it('package.json exposes the browser-safe entry @password-manager/crypto/client', () => {
    const pkg = JSON.parse(readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
    expect(pkg.exports['./client']).toBe('./src/client-derivation.ts');
    expect(pkg.exports['.']).toBe('./src/index.ts');
  });
});
