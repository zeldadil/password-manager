/** @fileoverview Unit tests — pm-v1 resource secret encryption (t_daefb0ed).
 *
 * Normative reference: architecture/adr/ADR-010-resource-secret-format.md §1–§4, §6–§8.
 *
 * Card coverage:
 *   AC1 AES-256-GCM, fresh 12-byte IV, AAD bytes, base64 layout .. "format"
 *   AC2 unknown keys kept; one generic error for every failure .... "payload", "failures"
 *   AC3 plaintext buffers zeroed; not in the server barrel ......... "memory", "module boundary"
 *   AC4 round trip, copy to another id, altered tag, distinct IVs .. "round trip", "binding", "IV"
 *   architect r2: the HKDF key from deriveClientKeys is refused .... "key"
 *
 * The format is pinned by an implementation independent of src/resource-secret.ts
 * (node:crypto AES-256-GCM), so a mutant that drops the AAD symmetrically on both sides,
 * or changes the AAD bytes, still fails.
 *
 * AR-3: positive + negative tests. AR-4: synthetic keys, ids and passwords only.
 */

import { beforeAll, afterEach, describe, it, expect, vi } from 'vitest';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import * as clientEntry from '../src/client-derivation';
import {
  deriveClientKeys,
  unwrapVaultKey,
  wrapVaultKey,
  type ClientCryptoKey,
} from '../src/client-derivation';
import {
  PM_V1_RESOURCE_AAD_PREFIX,
  RESOURCE_SECRET_DECRYPTION_FAILED,
  decryptResourceSecret,
  encryptResourceSecret,
  type ResourceSecretBlob,
  type ResourceSecretPayload,
} from '../src/resource-secret';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, '..');
const subtle = globalThis.crypto.subtle;

const KDF_TIMEOUT = 60_000;

const ID_A = '00000000-0000-4000-8000-00000000000a';
const ID_B = '00000000-0000-4000-8000-00000000000b';
const PAYLOAD: ResourceSecretPayload = { v: 1, password: 'pw-synth-1' };

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
const aadOf = (id: string) => Buffer.from(`pm-v1/resource-secret/${id}`, 'ascii');

/** Independent AES-256-GCM seal (node:crypto) in the ADR-010 wire layout. */
function nodeSeal(rawKey: Uint8Array, aad: Buffer | null, plaintext: Uint8Array): ResourceSecretBlob {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', rawKey, iv, { authTagLength: 16 });
  if (aad) c.setAAD(aad);
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return { ciphertext: b64(ct), iv: b64(iv), tag: b64(c.getAuthTag()) };
}

/** Independent AES-256-GCM open (node:crypto); throws on any mismatch. */
function nodeOpen(rawKey: Uint8Array, aad: Buffer | null, blob: ResourceSecretBlob): string {
  const d = createDecipheriv('aes-256-gcm', rawKey, unb64(blob.iv), { authTagLength: 16 });
  if (aad) d.setAAD(aad);
  d.setAuthTag(unb64(blob.tag));
  return Buffer.concat([d.update(unb64(blob.ciphertext)), d.final()]).toString('utf8');
}

async function importVaultKey(raw: Uint8Array, usages: string[] = ['encrypt', 'decrypt']) {
  return subtle.importKey('raw', new Uint8Array(raw), { name: 'AES-GCM' }, false, usages as Parameters<typeof subtle.importKey>[4]);
}

/** `{"v":1,"password":"pw<byte>"}` as raw bytes. With 0xff the bytes are invalid UTF-8, yet a
 * lenient (non-fatal) decoder turns them into valid JSON with U+FFFD in the password. */
function utf8WithInvalidByte(byte = 0xff): Uint8Array {
  const enc = new TextEncoder();
  return new Uint8Array([...enc.encode('{"v":1,"password":"pw'), byte, ...enc.encode('"}')]);
}

/** Expect the generic decryption error; return it for identity comparisons. */
async function expectDecryptionFailed(p: Promise<unknown>): Promise<Error> {
  const err = await p.then(
    () => {
      throw new Error('expected decryptResourceSecret to reject');
    },
    (e: unknown) => e as Error,
  );
  expect(err).toBeInstanceOf(Error);
  expect(err.constructor).toBe(Error);
  expect(err.message).toBe(RESOURCE_SECRET_DECRYPTION_FAILED);
  expect(err.message).toBe('decryption failed');
  expect(err.cause).toBeUndefined();
  return err;
}

let rawVaultKey: Uint8Array;
let vaultKey: ClientCryptoKey; // imported straight from synthetic raw bytes
let unwrappedVaultKey: ClientCryptoKey; // the real path: deriveClientKeys → wrap → unwrap
let hkdfKey: ClientCryptoKey; // ClientKeys.vaultKey, usages encrypt + unwrapKey

beforeAll(async () => {
  rawVaultKey = new Uint8Array(randomBytes(32));
  vaultKey = await importVaultKey(rawVaultKey);
  const keys = await deriveClientKeys(
    'synthetic master pw',
    new Uint8Array(randomBytes(16)),
    new Uint8Array(randomBytes(32)),
  );
  hkdfKey = keys.vaultKey;
  unwrappedVaultKey = await unwrapVaultKey(hkdfKey, await wrapVaultKey(hkdfKey, rawVaultKey));
}, KDF_TIMEOUT);

afterEach(() => {
  vi.restoreAllMocks();
});

// ─── AC4 — round trip ───────────────────────────────────────────────────────

describe('round trip', () => {
  it('decrypt(encrypt(payload)) returns the payload (imported vault key)', async () => {
    const blob = await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
    expect(await decryptResourceSecret(vaultKey, ID_A, blob)).toEqual(PAYLOAD);
  });

  it('works with the vault key unwrapped by unwrapVaultKey (the SessionProvider key)', async () => {
    const blob = await encryptResourceSecret(unwrappedVaultKey, ID_A, PAYLOAD);
    expect(await decryptResourceSecret(unwrappedVaultKey, ID_A, blob)).toEqual(PAYLOAD);
    // Same raw key bytes, so the imported key reads it too.
    expect(await decryptResourceSecret(vaultKey, ID_A, blob)).toEqual(PAYLOAD);
  });

  it('round-trips non-ASCII passwords (UTF-8)', async () => {
    const p: ResourceSecretPayload = { v: 1, password: 'é-ß-日本-🔑' };
    const blob = await encryptResourceSecret(vaultKey, ID_A, p);
    expect(await decryptResourceSecret(vaultKey, ID_A, blob)).toEqual(p);
  });
});

// ─── AC1 — format ───────────────────────────────────────────────────────────

describe('format (ADR-010 §2–§4)', () => {
  it('returns standard padded base64: iv 12 bytes, tag 16 bytes, ciphertext = plaintext length', async () => {
    const blob = await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
    expect(Object.keys(blob).sort()).toEqual(['ciphertext', 'iv', 'tag']);
    const std = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
    for (const v of Object.values(blob)) expect(v).toMatch(std);
    expect(unb64(blob.iv).byteLength).toBe(12);
    expect(unb64(blob.tag).byteLength).toBe(16);
    expect(unb64(blob.ciphertext).byteLength).toBe(Buffer.byteLength(JSON.stringify(PAYLOAD)));
  });

  it('an independent AES-256-GCM (node:crypto) opens it with AAD = ASCII "pm-v1/resource-secret/" + id', async () => {
    expect(PM_V1_RESOURCE_AAD_PREFIX).toBe('pm-v1/resource-secret/');
    expect(aadOf(ID_A).byteLength).toBe(58);
    const blob = await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
    expect(JSON.parse(nodeOpen(rawVaultKey, aadOf(ID_A), blob))).toEqual(PAYLOAD);
  });

  it('the AAD is really applied: the independent open without AAD fails (kills "AAD removed")', async () => {
    const blob = await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
    expect(() => nodeOpen(rawVaultKey, null, blob)).toThrow();
    expect(() => nodeOpen(rawVaultKey, aadOf(ID_B), blob)).toThrow();
  });

  it('decrypts a blob sealed independently with the ADR-010 AAD, and refuses one sealed without AAD', async () => {
    const plain = new TextEncoder().encode(JSON.stringify(PAYLOAD));
    expect(await decryptResourceSecret(vaultKey, ID_A, nodeSeal(rawVaultKey, aadOf(ID_A), plain))).toEqual(PAYLOAD);
    await expectDecryptionFailed(decryptResourceSecret(vaultKey, ID_A, nodeSeal(rawVaultKey, null, plain)));
  });

  it('uses the canonical lowercase id: an uppercase id gives the same AAD bytes', async () => {
    const blob = await encryptResourceSecret(vaultKey, ID_A.toUpperCase(), PAYLOAD);
    expect(JSON.parse(nodeOpen(rawVaultKey, aadOf(ID_A), blob))).toEqual(PAYLOAD);
    expect(await decryptResourceSecret(vaultKey, ID_A, blob)).toEqual(PAYLOAD);
  });

  it('refuses a resourceId that is not a 36-character UUID', async () => {
    for (const bad of ['', 'not-a-uuid', ID_A.replace(/-/g, ''), `${ID_A} `, `{${ID_A}}`]) {
      await expect(encryptResourceSecret(vaultKey, bad, PAYLOAD)).rejects.toThrow(TypeError);
      await expect(
        decryptResourceSecret(vaultKey, bad, { ciphertext: 'AA==', iv: 'AA==', tag: 'AA==' }),
      ).rejects.toThrow(TypeError);
    }
  });
});

// ─── AC4 — IV ───────────────────────────────────────────────────────────────

describe('IV (ADR-010 §2)', () => {
  it('two encryptions of the same plaintext give different IVs and ciphertexts (kills "fixed IV")', async () => {
    const a = await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
    const b = await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
    expect(a.tag).not.toBe(b.tag);
  });

  it('draws the IV from crypto.getRandomValues, 12 bytes, on every call', async () => {
    const spy = vi.spyOn(globalThis.crypto, 'getRandomValues');
    const blob = await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
    await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
    expect(spy).toHaveBeenCalledTimes(2);
    const drawn = spy.mock.results[0].value as Uint8Array;
    expect(drawn.byteLength).toBe(12);
    expect(b64(drawn)).toBe(blob.iv);
  });

  it('100 encryptions give 100 distinct IVs', async () => {
    const ivs = new Set<string>();
    for (let i = 0; i < 100; i++) ivs.add((await encryptResourceSecret(vaultKey, ID_A, PAYLOAD)).iv);
    expect(ivs.size).toBe(100);
  });
});

// ─── AC4 — binding and tampering ────────────────────────────────────────────

describe('binding and tampering (ADR-010 §4, §7)', () => {
  it('a ciphertext copied to another resource id is refused', async () => {
    const blob = await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
    await expectDecryptionFailed(decryptResourceSecret(vaultKey, ID_B, blob));
  });

  it('an altered tag is refused (every byte position)', async () => {
    const blob = await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
    const tag = unb64(blob.tag);
    for (let i = 0; i < tag.byteLength; i++) {
      const t = new Uint8Array(tag);
      t[i] ^= 0x01;
      await expectDecryptionFailed(decryptResourceSecret(vaultKey, ID_A, { ...blob, tag: b64(t) }));
    }
  });

  it('an altered ciphertext or IV is refused', async () => {
    const blob = await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
    const ct = unb64(blob.ciphertext);
    ct[0] ^= 0x80;
    await expectDecryptionFailed(decryptResourceSecret(vaultKey, ID_A, { ...blob, ciphertext: b64(ct) }));
    const iv = unb64(blob.iv);
    iv[11] ^= 0x01;
    await expectDecryptionFailed(decryptResourceSecret(vaultKey, ID_A, { ...blob, iv: b64(iv) }));
  });

  it('a different vault key is refused', async () => {
    const blob = await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
    const other = await importVaultKey(new Uint8Array(randomBytes(32)));
    await expectDecryptionFailed(decryptResourceSecret(other, ID_A, blob));
  });
});

// ─── AC2 — payload ──────────────────────────────────────────────────────────

describe('payload (ADR-010 §6)', () => {
  it('keeps unknown keys, nested values included, through encrypt and decrypt', async () => {
    const p: ResourceSecretPayload = {
      v: 1,
      password: 'pw-synth-2',
      notes: 'synthetic note',
      custom: [{ label: 'pin', value: '0000' }],
      futureFlag: true,
      nothing: null,
    };
    const blob = await encryptResourceSecret(vaultKey, ID_A, p);
    expect(JSON.parse(nodeOpen(rawVaultKey, aadOf(ID_A), blob))).toEqual(p);
    expect(await decryptResourceSecret(vaultKey, ID_A, blob)).toEqual(p);
  });

  it('keeps unknown keys written by another (newer) client', async () => {
    const plain = new TextEncoder().encode('{"v":1,"password":"pw-x","totp":{"digits":6}}');
    const out = await decryptResourceSecret(vaultKey, ID_A, nodeSeal(rawVaultKey, aadOf(ID_A), plain));
    expect(out).toEqual({ v: 1, password: 'pw-x', totp: { digits: 6 } });
  });

  it('encrypt refuses a payload without v = 1 and a string password', async () => {
    const bad: unknown[] = [
      { v: 2, password: 'pw' },
      { v: '1', password: 'pw' },
      { password: 'pw' },
      { v: 1 },
      { v: 1, password: 42 },
      [1, 'pw'],
      null,
      'pw',
    ];
    for (const p of bad) {
      await expect(encryptResourceSecret(vaultKey, ID_A, p as ResourceSecretPayload)).rejects.toThrow(TypeError);
    }
  });
});

// ─── AC2 — one generic error ────────────────────────────────────────────────

describe('failures (ADR-010 §7): every case gives the same "decryption failed"', () => {
  it('bad tag, other id, invalid JSON, invalid UTF-8, v ≠ 1, malformed blob → identical errors', async () => {
    const good = await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
    const seal = (text: string | Uint8Array) =>
      nodeSeal(rawVaultKey, aadOf(ID_A), typeof text === 'string' ? new TextEncoder().encode(text) : text);
    const tag = unb64(good.tag);
    tag[0] ^= 0xff;

    const cases: Array<[string, string, ResourceSecretBlob]> = [
      ['bad tag', ID_A, { ...good, tag: b64(tag) }],
      ['other id (AAD)', ID_B, good],
      ['invalid JSON', ID_A, seal('{"v":1,"password":')],
      ['not JSON at all', ID_A, seal('pw-synth-1')],
      ['invalid UTF-8', ID_A, seal(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]))],
      // Valid JSON once a lenient decoder swaps 0xff for U+FFFD: pins the fatal decoder.
      ['invalid UTF-8 inside a valid-JSON password', ID_A, seal(utf8WithInvalidByte())],
      ['v = 2', ID_A, seal('{"v":2,"password":"pw"}')],
      ['v = "1"', ID_A, seal('{"v":"1","password":"pw"}')],
      ['v missing', ID_A, seal('{"password":"pw"}')],
      ['password missing', ID_A, seal('{"v":1}')],
      ['JSON array', ID_A, seal('[1,"pw"]')],
      ['JSON null', ID_A, seal('null')],
      ['iv not base64', ID_A, { ...good, iv: '!!!!' }],
      ['iv 16 bytes', ID_A, { ...good, iv: b64(new Uint8Array(16)) }],
      ['tag 12 bytes', ID_A, { ...good, tag: b64(new Uint8Array(12)) }],
      ['unpadded base64', ID_A, { ...good, tag: good.tag.replace(/=+$/, '') }],
      ['empty ciphertext', ID_A, { ...good, ciphertext: '' }],
      ['missing field', ID_A, { iv: good.iv, tag: good.tag } as ResourceSecretBlob],
    ];

    const seen = new Set<string>();
    for (const [, id, blob] of cases) {
      const err = await expectDecryptionFailed(decryptResourceSecret(vaultKey, id, blob));
      seen.add(`${err.name}|${err.message}|${Object.keys(err).join(',')}`);
    }
    expect(seen.size).toBe(1);
  });

  it('invalid UTF-8 inside an otherwise valid JSON password is refused (fatal decoder, not U+FFFD)', async () => {
    // Positive control: the same layout with an ASCII byte decrypts.
    const ok = nodeSeal(rawVaultKey, aadOf(ID_A), utf8WithInvalidByte(0x41));
    await expect(decryptResourceSecret(vaultKey, ID_A, ok)).resolves.toEqual({ v: 1, password: 'pwA' });
    // 0xff is never valid UTF-8; a lenient decoder would return password 'pw\uFFFD'.
    const bad = nodeSeal(rawVaultKey, aadOf(ID_A), utf8WithInvalidByte(0xff));
    await expectDecryptionFailed(decryptResourceSecret(vaultKey, ID_A, bad));
  });

  it('the error carries no plaintext', async () => {
    const plain = '{"v":2,"password":"pw-leak-1"}';
    const blob = nodeSeal(rawVaultKey, aadOf(ID_A), new TextEncoder().encode(plain));
    const err = await expectDecryptionFailed(decryptResourceSecret(vaultKey, ID_A, blob));
    expect(String(err.stack)).not.toContain('pw-leak-1');
    expect(JSON.stringify(err)).not.toContain('pw-leak-1');
  });
});

// ─── architect r2 — key ─────────────────────────────────────────────────────

describe('key (ADR-010 §1)', () => {
  it('refuses the HKDF key from deriveClientKeys (usages encrypt + unwrapKey), on encrypt and decrypt', async () => {
    expect((hkdfKey as { usages: string[] }).usages).toContain('unwrapKey');
    await expect(encryptResourceSecret(hkdfKey, ID_A, PAYLOAD)).rejects.toThrow(/HKDF key/);
    await expect(encryptResourceSecret(hkdfKey, ID_A, PAYLOAD)).rejects.toThrow(TypeError);
    const blob = await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
    await expect(decryptResourceSecret(hkdfKey, ID_A, blob)).rejects.toThrow(/HKDF key/);
  });

  it('the HKDF-key refusal happens before any AES-GCM call', async () => {
    const enc = vi.spyOn(subtle, 'encrypt');
    const dec = vi.spyOn(subtle, 'decrypt');
    const blob = { ciphertext: 'AA==', iv: b64(new Uint8Array(12)), tag: b64(new Uint8Array(16)) };
    await expect(encryptResourceSecret(hkdfKey, ID_A, PAYLOAD)).rejects.toThrow(TypeError);
    await expect(decryptResourceSecret(hkdfKey, ID_A, blob)).rejects.toThrow(TypeError);
    expect(enc).not.toHaveBeenCalled();
    expect(dec).not.toHaveBeenCalled();
  });

  it('refuses any AES-GCM key carrying wrapKey or unwrapKey', async () => {
    for (const extra of ['wrapKey', 'unwrapKey']) {
      const k = await importVaultKey(rawVaultKey, ['encrypt', 'decrypt', extra]);
      await expect(encryptResourceSecret(k, ID_A, PAYLOAD)).rejects.toThrow(/HKDF key/);
      const blob = await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
      await expect(decryptResourceSecret(k, ID_A, blob)).rejects.toThrow(/HKDF key/);
    }
  });

  it('refuses a non AES-256-GCM key and a missing usage', async () => {
    const aes128 = await subtle.importKey('raw', new Uint8Array(16), 'AES-GCM', false, ['encrypt', 'decrypt']);
    await expect(encryptResourceSecret(aes128, ID_A, PAYLOAD)).rejects.toThrow(TypeError);
    const decOnly = await importVaultKey(rawVaultKey, ['decrypt']);
    await expect(encryptResourceSecret(decOnly, ID_A, PAYLOAD)).rejects.toThrow(TypeError);
    const encOnly = await importVaultKey(rawVaultKey, ['encrypt']);
    const blob = await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
    await expect(decryptResourceSecret(encOnly, ID_A, blob)).rejects.toThrow(TypeError);
    await expect(encryptResourceSecret({} as ClientCryptoKey, ID_A, PAYLOAD)).rejects.toThrow(TypeError);
  });
});

// ─── AC3 — memory ───────────────────────────────────────────────────────────

describe('memory (ADR-010 §8)', () => {
  it('encrypt zeroes the plaintext buffer it handed to AES-GCM', async () => {
    const enc = vi.spyOn(subtle, 'encrypt');
    await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
    expect(enc).toHaveBeenCalledTimes(1);
    const data = enc.mock.calls[0][2] as Uint8Array;
    expect(data.byteLength).toBe(Buffer.byteLength(JSON.stringify(PAYLOAD)));
    expect(data.every((x) => x === 0)).toBe(true);
  });

  it('decrypt zeroes the decrypted plaintext buffer, on success and on a v ≠ 1 failure', async () => {
    const real = subtle.decrypt.bind(subtle);
    const outputs: ArrayBuffer[] = [];
    vi.spyOn(subtle, 'decrypt').mockImplementation(async (...args: Parameters<typeof real>) => {
      const out = await real(...args);
      outputs.push(out);
      return out;
    });
    const blob = await encryptResourceSecret(vaultKey, ID_A, PAYLOAD);
    expect(await decryptResourceSecret(vaultKey, ID_A, blob)).toEqual(PAYLOAD);
    const v2 = nodeSeal(rawVaultKey, aadOf(ID_A), new TextEncoder().encode('{"v":2,"password":"pw"}'));
    await expectDecryptionFailed(decryptResourceSecret(vaultKey, ID_A, v2));

    expect(outputs).toHaveLength(2);
    for (const out of outputs) {
      const view = new Uint8Array(out);
      expect(view.byteLength).toBeGreaterThan(0);
      expect(view.every((x) => x === 0)).toBe(true);
    }
  });
});

// ─── AC3 — module boundary ──────────────────────────────────────────────────

describe('module boundary (ADR-008 C §8, ADR-010 §8)', () => {
  it('the server barrel (src/index.ts) does not re-export the resource secret functions', async () => {
    const index = await import('../src/index');
    expect(Object.keys(index)).not.toContain('encryptResourceSecret');
    expect(Object.keys(index)).not.toContain('decryptResourceSecret');
    const src = readFileSync(path.join(pkgRoot, 'src/index.ts'), 'utf8');
    expect(src).not.toMatch(/from '\.\/resource-secret'/);
    expect(src).not.toMatch(/from '\.\/client-derivation'/);
  });

  it('@password-manager/crypto/client exposes both functions', () => {
    const pkg = JSON.parse(readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
    expect(pkg.exports['./client']).toBe('./src/client-derivation.ts');
    expect(clientEntry.encryptResourceSecret).toBe(encryptResourceSecret);
    expect(clientEntry.decryptResourceSecret).toBe(decryptResourceSecret);
  });

  it('src/resource-secret.ts is browser-safe and calls AES-GCM only through WebCrypto', () => {
    const code = readFileSync(path.join(pkgRoot, 'src/resource-secret.ts'), 'utf8');
    expect(code).not.toMatch(/from 'node:|require\(/);
    expect(code).not.toMatch(/from 'argon2'/);
    expect(code).not.toMatch(/importKey|exportKey/);
  });
});
