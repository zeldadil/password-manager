/** @fileoverview BE-OPB-3 (t_d3d7ac3d) — unit tests for the pure pm-v1
 * registration body validator (src/auth/register-body.ts, ADR-008 A §1.4, §2.1).
 * Synthetic data only (AR-4).
 */

import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { KDF_PARAMS } from '@password-manager/crypto';
import {
  decodeStrictBase64,
  kdfParamsError,
  disallowedFieldError,
  validateRegisterBody,
  REGISTER_SIZES,
  ALLOWED_REGISTER_FIELDS,
} from '../../src/auth/register-body';
import { syntheticRegisterBody } from '../helpers/pm-v1-register';

describe('decodeStrictBase64 (A §1.4: standard alphabet, padded, canonical)', () => {
  it('accepts canonical padded base64 of every A §2.1 size', () => {
    for (const n of [12, 16, 32]) {
      const bytes = randomBytes(n);
      const out = decodeStrictBase64(bytes.toString('base64'));
      expect(out && Buffer.compare(out, bytes)).toBe(0);
    }
  });

  it.each([
    ['missing padding', 'AAAAAAAAAAAAAAAAAAAAAA'],
    ['url-safe alphabet', '-_-_-_-_-_-_-_-_-_-_-w=='],
    ['embedded space', 'AAAA AAAAAAAAAAAAAAAAAA=='],
    ['trailing newline', 'AAAAAAAAAAAAAAAAAAAAAA==\n'],
    ['non-canonical padding bits', 'AAAAAAAAAAAAAAAAAAAAAB=='],
    ['too much padding', 'AAAAAAAAAAAAAAAAAAAAAA==='],
    ['empty string', ''],
  ])('rejects %s', (_label, value) => {
    expect(decodeStrictBase64(value)).toBeNull();
  });

  it.each([[null], [undefined], [42], [{}], [['QQ==']]])('rejects non-string %j', (value) => {
    expect(decodeStrictBase64(value)).toBeNull();
  });
});

describe('kdfParamsError (A §2.1: deep-equal KDF_PARAMS)', () => {
  it('accepts an exact copy and a key-reordered copy', () => {
    expect(kdfParamsError({ ...KDF_PARAMS })).toBeNull();
    const reordered = Object.fromEntries(Object.entries(KDF_PARAMS).reverse());
    expect(kdfParamsError(reordered)).toBeNull();
  });

  it('rejects loose equality ("65536" == 65536) — strict comparison only', () => {
    expect(kdfParamsError({ ...KDF_PARAMS, memory: String(KDF_PARAMS.memory) })).toEqual({
      field: '/kdfParams/memory',
      message: 'must equal KDF_PARAMS',
    });
  });

  it('rejects an extra key, a missing key and non-objects', () => {
    expect(kdfParamsError({ ...KDF_PARAMS, salt: 'x' })?.field).toBe('/kdfParams/salt');
    const { hashLength: _drop, ...missing } = KDF_PARAMS;
    expect(kdfParamsError(missing)?.field).toBe('/kdfParams/hashLength');
    for (const bad of [null, [], 'argon2id', 1]) expect(kdfParamsError(bad)?.field).toBe('/kdfParams');
  });

  it('does not treat inherited properties as present', () => {
    const proto = Object.create({ ...KDF_PARAMS });
    expect(kdfParamsError(proto)).not.toBeNull();
  });
});

describe('disallowedFieldError', () => {
  it('reports password fields before any other unknown field', () => {
    expect(disallowedFieldError({ zzz: 1, password: 'x' })?.field).toBe('/password');
    expect(disallowedFieldError({ zzz: 1, masterPassword: 'x' })?.field).toBe('/masterPassword');
    expect(disallowedFieldError({ zzz: 1 })?.field).toBe('/zzz');
  });

  it('allows exactly the A §2.1 field set', () => {
    expect([...ALLOWED_REGISTER_FIELDS].sort()).toEqual(
      [
        'authProof',
        'email',
        'kdfParams',
        'salt',
        'username',
        'vaultKeyEncrypted',
        'vaultKeyIv',
        'vaultKeyTag',
        'verifierSecret',
      ].sort(),
    );
  });
});

describe('validateRegisterBody', () => {
  it('decodes a valid body to buffers of the exact sizes', () => {
    const body = syntheticRegisterBody({ email: 'unit@example.test', username: 'unituser' });
    const result = validateRegisterBody(body);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const [field, size] of Object.entries(REGISTER_SIZES)) {
      const value = result.value[field as keyof typeof REGISTER_SIZES];
      expect(value.length, field).toBe(size);
      expect(value.toString('base64'), field).toBe(body[field as keyof typeof body]);
    }
  });

  it('pins the A §2.1 sizes 16/32/32/12/16 (+ 32 for the wrapped key)', () => {
    expect(REGISTER_SIZES).toEqual({
      salt: 16,
      verifierSecret: 32,
      authProof: 32,
      vaultKeyEncrypted: 32,
      vaultKeyIv: 12,
      vaultKeyTag: 16,
    });
  });

  it('rejects non-object bodies', () => {
    for (const bad of [null, [], 'x', 3]) expect(validateRegisterBody(bad).ok).toBe(false);
  });

  it('never echoes a submitted value in the error message', () => {
    const short = randomBytes(15).toString('base64');
    const result = validateRegisterBody(
      syntheticRegisterBody({ email: 'unit2@example.test', username: 'unituser2' }, { salt: short }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.field).toBe('/salt');
    expect(JSON.stringify(result.error).includes(short)).toBe(false);
  });
});
