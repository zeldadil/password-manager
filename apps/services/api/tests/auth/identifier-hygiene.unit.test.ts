/** @fileoverview t_f1a078ba — ADR-008 C §12 identifier hygiene at registration,
 * unit level (pure validator src/auth/register-body.ts).
 *
 *   - email and username are trimmed BEFORE validation and storage;
 *   - both are returned (hence stored) in lowercase;
 *   - a username containing '@' → /username (the two namespaces of the A §3.2
 *     `identifier` lookup never overlap);
 *   - an email longer than 254 characters → /email (checked after trimming);
 *   - vaultKeyEncrypted decodes to exactly 32 bytes (31 and 33 refused).
 *
 * Every rule has a test that fails when the rule is removed; the mutants are
 * listed with their outcome in tests/evidence/t_f1a078ba/.
 * Synthetic data only (AR-4): `.test` domains, random bytes.
 */

import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  validateRegisterBody,
  normalizeRegisterIdentity,
  MAX_EMAIL_LENGTH,
  type RegisterValidationResult,
} from '../../src/auth/register-body';
import { normalizeIdentifier } from '../../src/auth/prelogin';
import { syntheticRegisterBody } from '../helpers/pm-v1-register';

const DEFAULT_ID = { email: 'hyg@example.test', username: 'hyguser' };

function validate(identity: Partial<typeof DEFAULT_ID>, overrides: Record<string, unknown> = {}) {
  return validateRegisterBody(syntheticRegisterBody({ ...DEFAULT_ID, ...identity }, overrides));
}

function errorOf(result: RegisterValidationResult) {
  expect(result.ok).toBe(false);
  return result.ok ? undefined : result.error;
}

/** An address of exactly `n` characters: 64-char local part, `.test` domain. */
function emailOfLength(n: number): string {
  const local = 'a'.repeat(64);
  const label = 'b'.repeat(n - local.length - 1 - '.test'.length);
  const email = `${local}@${label}.test`;
  expect(email).toHaveLength(n);
  return email;
}

describe('C §12: trimming before validation and storage', () => {
  it('trims the email: surrounding whitespace is accepted and removed', () => {
    // Without the trim the shape check (no whitespace) rejects this address.
    const result = validate({ email: ' \t trim1@example.test \n' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.email).toBe('trim1@example.test');
  });

  it('trims the username: the stored value carries no whitespace', () => {
    const result = validate({ username: '  trimmeduser\t' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.username).toBe('trimmeduser');
  });

  it('the username length is checked AFTER trimming (3 to 32)', () => {
    // 2 real characters padded to 6: refused.
    expect(errorOf(validate({ username: '  ab  ' }))).toEqual({
      field: '/username',
      message: 'must be a string of 3 to 32 characters',
    });
    // 32 real characters padded to 36: accepted, stored as the 32.
    const thirtyTwo = 'u'.repeat(32);
    const result = validate({ username: `  ${thirtyTwo}  ` });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.username).toBe(thirtyTwo);
    // Whitespace only: refused.
    expect(errorOf(validate({ username: '      ' }))?.field).toBe('/username');
  });
});

describe('C §12: email and username are stored in lowercase', () => {
  it('lowercases the email', () => {
    const result = validate({ email: 'Victim@Example.TEST' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.email).toBe('victim@example.test');
  });

  it("lowercases the username ('Bob' → 'bob')", () => {
    const result = validate({ username: 'BobUser' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.username).toBe('bobuser');
  });

  it('applies the same transformation as the lookup (A §3.1.1 normalizeIdentifier)', () => {
    for (const s of ['  Victim@Example.TEST ', '\tBOB\n', 'mixedCase', ' ÉLODIE ', 'a\u00a0b ']) {
      expect(normalizeRegisterIdentity(s), JSON.stringify(s)).toBe(normalizeIdentifier(s));
    }
  });
});

describe("C §12: a username never contains '@' (no overlap with the email namespace)", () => {
  it.each([
    ['an email-shaped username (non-collision case)', 'a@b.test'],
    ['a trailing @', 'someone@'],
    ['a leading @', '@someone'],
    ['@ inside surrounding whitespace', '  vic@example.test  '],
    ['an uppercase email-shaped username', 'VIC@EXAMPLE.TEST'],
  ])('400 /username for %s', (_label, username) => {
    expect(errorOf(validate({ username }))).toEqual({
      field: '/username',
      message: "must not contain '@'",
    });
  });

  it('the error does not echo the submitted username', () => {
    const username = `leak${randomBytes(4).toString('hex')}@example.test`;
    const error = errorOf(validate({ username }));
    expect(JSON.stringify(error).includes(username)).toBe(false);
  });

  it('a username without @ (dots, dashes, digits) is still accepted', () => {
    expect(validate({ username: 'first.last-01' }).ok).toBe(true);
  });
});

describe('C §12: an email is at most 254 characters', () => {
  it('pins the limit at 254', () => {
    expect(MAX_EMAIL_LENGTH).toBe(254);
  });

  it('254 characters → accepted', () => {
    const email = emailOfLength(254);
    const result = validate({ email });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.email).toBe(email);
  });

  it('255 characters → 400 /email', () => {
    expect(errorOf(validate({ email: emailOfLength(255) }))).toEqual({
      field: '/email',
      message: 'must be at most 254 characters',
    });
  });

  it('254 characters plus surrounding whitespace → accepted (length checked after trimming)', () => {
    const result = validate({ email: `  ${emailOfLength(254)}\t` });
    expect(result.ok).toBe(true);
  });
});

describe('C §12 / A §2.1: vaultKeyEncrypted is exactly 32 bytes', () => {
  it.each([31, 33, 48])('%i bytes → 400 /vaultKeyEncrypted', (n) => {
    expect(errorOf(validate({}, { vaultKeyEncrypted: randomBytes(n).toString('base64') }))).toEqual({
      field: '/vaultKeyEncrypted',
      message: 'must decode to exactly 32 bytes',
    });
  });

  it('32 bytes → accepted, returned verbatim', () => {
    const bytes = randomBytes(32);
    const result = validate({}, { vaultKeyEncrypted: bytes.toString('base64') });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.vaultKeyEncrypted.equals(bytes)).toBe(true);
  });
});
