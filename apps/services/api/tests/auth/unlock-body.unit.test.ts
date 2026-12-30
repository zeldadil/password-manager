/** @fileoverview Unit tests — pm-v1 unlock body validation (BE-OPB-5,
 * t_ee73a91a; ADR-008 A §1.4, §3.2). Pure function, no server. AR-4. */

import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  validateUnlockBody,
  disallowedUnlockFieldError,
  UNLOCK_AUTH_PROOF_BYTES,
} from '../../src/auth/unlock-body';
import { MAX_IDENTIFIER_LENGTH } from '../../src/auth/prelogin';

const proof = (n = 32) => randomBytes(n).toString('base64');

describe('validateUnlockBody (A §3.2)', () => {
  it('accepts { identifier, authProof } and decodes 32 bytes', () => {
    const p = proof();
    const r = validateUnlockBody({ identifier: 'user@example.test', authProof: p });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.identifier).toBe('user@example.test');
    expect(r.value.authProof.equals(Buffer.from(p, 'base64'))).toBe(true);
    expect(UNLOCK_AUTH_PROOF_BYTES).toBe(32);
  });

  it('normalizes the identifier exactly like prelogin (trim + lowercase)', () => {
    const r = validateUnlockBody({ identifier: '  User@Example.TEST\n', authProof: proof() });
    expect(r.ok && r.value.identifier).toBe('user@example.test');
  });

  it.each([
    ['not an object', null, ':global'],
    ['an array', [], ':global'],
    ['masterPassword', { identifier: 'a', authProof: proof(), masterPassword: 'x' }, '/masterPassword'],
    ['password', { identifier: 'a', authProof: proof(), password: 'x' }, '/password'],
    ['legacy email selector', { email: 'a@example.test', authProof: proof() }, '/email'],
    ['legacy username selector', { identifier: 'a', authProof: proof(), username: 'a' }, '/username'],
    ['identifier missing', { authProof: proof() }, '/identifier'],
    ['identifier a number', { identifier: 7, authProof: proof() }, '/identifier'],
    ['identifier blank', { identifier: ' \t ', authProof: proof() }, '/identifier'],
    ['identifier too long', { identifier: 'a'.repeat(MAX_IDENTIFIER_LENGTH + 1), authProof: proof() }, '/identifier'],
    ['authProof missing', { identifier: 'a' }, '/authProof'],
    ['authProof empty', { identifier: 'a', authProof: '' }, '/authProof'],
    ['authProof 31 bytes', { identifier: 'a', authProof: proof(31) }, '/authProof'],
    ['authProof 33 bytes', { identifier: 'a', authProof: proof(33) }, '/authProof'],
    ['authProof unpadded', { identifier: 'a', authProof: proof().replace(/=+$/, '') }, '/authProof'],
    ['authProof url-safe', { identifier: 'a', authProof: '-_' + proof().slice(2) }, '/authProof'],
    ['authProof with whitespace', { identifier: 'a', authProof: ' ' + proof() }, '/authProof'],
    ['authProof as byte array', { identifier: 'a', authProof: [...randomBytes(32)] }, '/authProof'],
  ])('rejects %s', (_name, body, field) => {
    const r = validateUnlockBody(body);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.field).toBe(field);
  });

  it('accepts an identifier of exactly MAX_IDENTIFIER_LENGTH characters', () => {
    expect(validateUnlockBody({ identifier: 'a'.repeat(MAX_IDENTIFIER_LENGTH), authProof: proof() }).ok).toBe(true);
  });

  it('t_b14f6627: literal boundary — 320 characters accepted, 321 refused on /identifier', () => {
    const ofLength = (n: number) => `${'a'.repeat(n - '@example.test'.length)}@example.test`;
    expect(validateUnlockBody({ identifier: ofLength(320), authProof: proof() }).ok).toBe(true);
    const r = validateUnlockBody({ identifier: ofLength(321), authProof: proof() });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.field).toBe('/identifier');
  });

  it('error messages never echo the received values', () => {
    const p = proof(31);
    const r = validateUnlockBody({ identifier: 'leak@example.test', authProof: p });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.message).not.toContain(p);
      expect(r.error.message).not.toContain('leak@example.test');
    }
  });

  it('disallowedUnlockFieldError names forbidden password keys before other unknown keys', () => {
    expect(disallowedUnlockFieldError({ zzz: 1, masterPassword: 'x' })?.field).toBe('/masterPassword');
    expect(disallowedUnlockFieldError({ identifier: 'a', authProof: 'b' })).toBeNull();
  });
});
