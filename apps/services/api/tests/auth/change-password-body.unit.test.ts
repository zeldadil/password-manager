/** @fileoverview pm-v1 change-password body validation — unit tests
 * (BE-OPB-6, t_b3c518e5; ADR-008 Part C §6, A §1.4 / §2.1 sizes).
 *
 * Test type: unit (pure function, no server, no DB).
 */

import { describe, it, expect } from 'vitest';
import './test-env';
import { randomBytes } from 'node:crypto';
import {
  validateChangePasswordBody,
  disallowedChangePasswordFieldError,
  ALLOWED_CHANGE_PASSWORD_FIELDS,
  CHANGE_PASSWORD_SIZES,
} from '../../src/auth/change-password-body';

const b64 = (n: number) => randomBytes(n).toString('base64');

function validBody(): Record<string, unknown> {
  return {
    identifier: '  User.Body@Example.test ',
    oldAuthProof: b64(32),
    newVerifierSecret: b64(32),
    newAuthProof: b64(32),
    newVaultKeyEncrypted: b64(32),
    newVaultKeyIv: b64(12),
    newVaultKeyTag: b64(16),
  };
}

describe('BE-OPB-6: validateChangePasswordBody (C §6)', () => {
  it('allows exactly the seven C §6 fields', () => {
    expect([...ALLOWED_CHANGE_PASSWORD_FIELDS].sort()).toEqual(
      [
        'identifier',
        'oldAuthProof',
        'newVerifierSecret',
        'newAuthProof',
        'newVaultKeyEncrypted',
        'newVaultKeyIv',
        'newVaultKeyTag',
      ].sort(),
    );
  });

  it('sizes are the registration sizes (32/32/32/32/12/16)', () => {
    expect(CHANGE_PASSWORD_SIZES).toEqual({
      oldAuthProof: 32,
      newVerifierSecret: 32,
      newAuthProof: 32,
      newVaultKeyEncrypted: 32,
      newVaultKeyIv: 12,
      newVaultKeyTag: 16,
    });
  });

  it('decodes a valid body; identifier lowercased + trimmed; replacement maps to the users columns', () => {
    const raw = validBody();
    const r = validateChangePasswordBody(raw);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.identifier).toBe('user.body@example.test');
    expect(r.value.oldAuthProof.equals(Buffer.from(raw.oldAuthProof as string, 'base64'))).toBe(true);
    expect(r.value.newAuthProof.equals(Buffer.from(raw.newAuthProof as string, 'base64'))).toBe(true);
    expect(Object.keys(r.value.replacement).sort()).toEqual(
      ['vaultKeyEncrypted', 'vaultKeyIv', 'vaultKeyTag', 'verifierSecret'].sort(),
    );
    expect(r.value.replacement.verifierSecret.equals(Buffer.from(raw.newVerifierSecret as string, 'base64'))).toBe(
      true,
    );
    expect(r.value.replacement.vaultKeyIv.length).toBe(12);
  });

  it.each(Object.entries(CHANGE_PASSWORD_SIZES))('%s: one byte short / long → error naming the field', (field, size) => {
    for (const n of [size - 1, size + 1]) {
      const r = validateChangePasswordBody({ ...validBody(), [field]: b64(n) });
      expect(r).toEqual({ ok: false, error: { field: `/${field}`, message: `must decode to exactly ${size} bytes` } });
    }
  });

  it.each([...ALLOWED_CHANGE_PASSWORD_FIELDS])('missing %s → error naming the field', (field) => {
    const body = validBody();
    delete body[field];
    const r = validateChangePasswordBody(body);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.field).toBe(`/${field}`);
  });

  it.each(['password', 'masterPassword', 'oldPassword', 'newPassword', 'oldMasterPassword', 'newMasterPassword'])(
    'password-shaped field %s is rejected by name, even with an otherwise valid body',
    (field) => {
      const r = validateChangePasswordBody({ ...validBody(), [field]: 'x' });
      expect(r).toEqual({ ok: false, error: { field: `/${field}`, message: 'password fields are not accepted (pm-v1)' } });
      expect(disallowedChangePasswordFieldError({ [field]: 'x' })?.field).toBe(`/${field}`);
    },
  );

  it('unknown field → "is not an allowed field"', () => {
    const r = validateChangePasswordBody({ ...validBody(), salt: b64(16) });
    expect(r).toEqual({ ok: false, error: { field: '/salt', message: 'is not an allowed field' } });
  });

  it.each([
    ['unpadded', (s: string) => s.replace(/=+$/, '')],
    ['url-safe alphabet', () => Buffer.alloc(32, 0xfb).toString('base64url') + '='],
    ['whitespace', (s: string) => ` ${s}`],
    // A canonical last char before '=' has its 2 low bits at 0; 'B' sets them.
    ['non-canonical trailing bits', (s: string) => s.replace(/.=$/, 'B=')],
  ])('non-canonical base64 (%s) → error', (_label, mutate) => {
    const raw = validBody();
    raw.newAuthProof = mutate(raw.newAuthProof as string);
    const r = validateChangePasswordBody(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.field).toBe('/newAuthProof');
  });

  it.each([null, [], 'str', 42])('non-object body %j → :global error', (raw) => {
    const r = validateChangePasswordBody(raw);
    expect(r).toEqual({ ok: false, error: { field: ':global', message: 'body must be a JSON object' } });
  });

  it('error messages never contain a received value', () => {
    const raw = validBody();
    raw.newAuthProof = b64(31);
    const r = validateChangePasswordBody(raw);
    expect(JSON.stringify(r)).not.toContain(raw.newAuthProof as string);
  });
});
