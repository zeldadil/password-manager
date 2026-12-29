/** @fileoverview BE-RES-2 (t_7d75c413): unit tests for resource-body.ts —
 * ADR-010 §5 (client id) and §9 (strict decode + sizes of the secret fields).
 *
 * Test type: unit (pure functions, no server, no DB).
 * Synthetic data only (SEC-001 AR-4): random bytes and fixed-pattern buffers.
 */

import { describe, it, expect } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  RESOURCE_SECRET_SIZES,
  UUID_V4_CANONICAL,
  resourceIdError,
  validateSecretFields,
} from '../src/routes/resource-body';

const b64 = (n: number) => randomBytes(n).toString('base64');
const goodSecrets = () => ({ secretCiphertext: b64(40), secretIv: b64(12), secretTag: b64(16) });

describe('resourceIdError — ADR-010 §5', () => {
  it('accepts crypto.randomUUID() output (canonical lowercase v4)', () => {
    for (let i = 0; i < 50; i += 1) {
      expect(resourceIdError({ id: randomUUID() })).toBeNull();
    }
  });

  it.each([
    ['absent', {}],
    ['undefined', { id: undefined }],
    ['null', { id: null }],
  ])('a missing id (%s) is "/id is required"', (_label, body) => {
    expect(resourceIdError(body)).toEqual({ field: '/id', message: 'is required (client-generated UUID v4)' });
  });

  const v4 = '3b241101-e2bb-4255-8caf-4136c566a962';
  it.each([
    ['uppercase', v4.toUpperCase()],
    ['mixed case', '3B241101-e2bb-4255-8caf-4136c566a962'],
    ['UUID v1 (version nibble 1)', '3b241101-e2bb-1255-8caf-4136c566a962'],
    ['UUID v7 (version nibble 7)', '3b241101-e2bb-7255-8caf-4136c566a962'],
    ['nil UUID', '00000000-0000-0000-0000-000000000000'],
    ['wrong variant (c)', '3b241101-e2bb-4255-caf0-4136c566a962'],
    ['wrong variant (7)', '3b241101-e2bb-4255-7caf-4136c566a962'],
    ['no hyphens', v4.replace(/-/g, '')],
    ['braces', `{${v4}}`],
    ['urn prefix', `urn:uuid:${v4}`],
    ['trailing newline', `${v4}\n`],
    ['leading space', ` ${v4}`],
    ['too short', v4.slice(0, 35)],
    ['empty string', ''],
    ['number', 42],
    ['one-element array (Ajv coerceTypes would unwrap it)', [v4]],
    ['object', { id: v4 }],
    ['boolean', true],
  ])('rejects %s with "/id must be a canonical lowercase UUID v4"', (_label, id) => {
    expect(resourceIdError({ id })).toEqual({ field: '/id', message: 'must be a canonical lowercase UUID v4' });
  });

  it('the pattern pins version 4 and the RFC 4122 variant exactly', () => {
    for (const variant of ['8', '9', 'a', 'b']) {
      expect(UUID_V4_CANONICAL.test(`3b241101-e2bb-4255-${variant}caf-4136c566a962`)).toBe(true);
    }
    for (const variant of ['0', '7', 'c', 'f']) {
      expect(UUID_V4_CANONICAL.test(`3b241101-e2bb-4255-${variant}caf-4136c566a962`)).toBe(false);
    }
  });

  it('a non-object body is a :global error', () => {
    expect(resourceIdError(null)?.field).toBe(':global');
    expect(resourceIdError([randomUUID()])?.field).toBe(':global');
    expect(resourceIdError('x')?.field).toBe(':global');
  });

  it('error messages never echo the received value', () => {
    const marker = 'zz-marker-not-a-uuid-zz';
    expect(JSON.stringify(resourceIdError({ id: marker }))).not.toContain(marker);
  });
});

describe('validateSecretFields — ADR-010 §9', () => {
  it('pins the sizes: IV 12, tag 16, ciphertext >= 1', () => {
    expect(RESOURCE_SECRET_SIZES).toEqual({ secretIv: 12, secretTag: 16, secretCiphertextMin: 1 });
  });

  it('create: decodes the three fields to the exact bytes sent', () => {
    const body = goodSecrets();
    const r = validateSecretFields(body, 'create');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.secretCiphertext!.toString('base64')).toBe(body.secretCiphertext);
    expect(r.value.secretIv!.toString('base64')).toBe(body.secretIv);
    expect(r.value.secretTag!.toString('base64')).toBe(body.secretTag);
  });

  it('create: a 1-byte ciphertext is the minimum accepted', () => {
    const r = validateSecretFields({ ...goodSecrets(), secretCiphertext: b64(1) }, 'create');
    expect(r.ok).toBe(true);
  });

  it.each(['secretCiphertext', 'secretIv', 'secretTag'] as const)('create: missing %s → "is required"', (field) => {
    const body: Record<string, unknown> = goodSecrets();
    delete body[field];
    expect(validateSecretFields(body, 'create')).toEqual({ ok: false, error: { field: `/${field}`, message: 'is required' } });
  });

  it.each([
    ['secretIv', 11, 'must decode to exactly 12 bytes'],
    ['secretIv', 13, 'must decode to exactly 12 bytes'],
    ['secretIv', 16, 'must decode to exactly 12 bytes'],
    ['secretTag', 15, 'must decode to exactly 16 bytes'],
    ['secretTag', 17, 'must decode to exactly 16 bytes'],
    ['secretTag', 12, 'must decode to exactly 16 bytes'],
  ] as const)('%s of %i bytes → 400 "%s" (create and update)', (field, size, message) => {
    for (const mode of ['create', 'update'] as const) {
      const r = validateSecretFields({ ...goodSecrets(), [field]: b64(size) }, mode);
      expect(r).toEqual({ ok: false, error: { field: `/${field}`, message } });
    }
  });

  const iv12 = Buffer.alloc(12, 0xab).toString('base64'); // "q6urq6urq6urq6ur"
  it.each([
    ['empty string', ''],
    ['URL-safe alphabet', Buffer.alloc(12, 0xfb).toString('base64url')],
    ['missing padding', Buffer.alloc(11, 0xab).toString('base64').replace(/=+$/, '')],
    ['embedded whitespace', `${iv12.slice(0, 8)} ${iv12.slice(8)}`],
    ['embedded newline', `${iv12.slice(0, 8)}\n${iv12.slice(8)}`],
    ['garbage', '!!!not-base64!!!'],
    ['number (Ajv would coerce to a string)', 123456789012],
    ['one-element array (Ajv would unwrap it)', [iv12]],
    ['null', null],
  ])('secretIv as %s → "must be standard padded base64"', (_label, value) => {
    for (const mode of ['create', 'update'] as const) {
      const r = validateSecretFields({ ...goodSecrets(), secretIv: value }, mode);
      expect(r).toEqual({ ok: false, error: { field: '/secretIv', message: 'must be standard padded base64' } });
    }
  });

  it('a non-canonical tag (non-zero trailing bits, same 16 decoded bytes) is rejected', () => {
    const canonical = Buffer.alloc(16, 0xcd).toString('base64'); // ends "zQ=="
    expect(canonical.endsWith('Q==')).toBe(true);
    const nonCanonical = `${canonical.slice(0, -3)}R==`; // 'R' sets a trailing bit
    expect(Buffer.from(nonCanonical, 'base64')).toEqual(Buffer.alloc(16, 0xcd)); // lenient decode agrees
    const r = validateSecretFields({ ...goodSecrets(), secretTag: nonCanonical }, 'create');
    expect(r).toEqual({ ok: false, error: { field: '/secretTag', message: 'must be standard padded base64' } });
  });

  it('an empty secretCiphertext is rejected on the field (strict decode refuses "")', () => {
    for (const mode of ['create', 'update'] as const) {
      const r = validateSecretFields({ ...goodSecrets(), secretCiphertext: '' }, mode);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.field).toBe('/secretCiphertext');
    }
  });

  it('update: absent fields are skipped; present fields are decoded', () => {
    expect(validateSecretFields({ name: 'x' }, 'update')).toEqual({ ok: true, value: {} });
    const iv = b64(12);
    const r = validateSecretFields({ secretIv: iv }, 'update');
    expect(r.ok).toBe(true);
    if (r.ok) expect(Object.keys(r.value)).toEqual(['secretIv']);
  });

  it('update: an explicit null is rejected (the columns are NOT NULL)', () => {
    const r = validateSecretFields({ secretTag: null }, 'update');
    expect(r).toEqual({ ok: false, error: { field: '/secretTag', message: 'must be standard padded base64' } });
  });

  it('reports the first failing field in a fixed order (ciphertext, iv, tag)', () => {
    const r = validateSecretFields({ secretCiphertext: '', secretIv: b64(3), secretTag: b64(3) }, 'create');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.field).toBe('/secretCiphertext');
  });

  it('error messages never echo the received value', () => {
    const marker = 'zzMarkerNotBase64zz!';
    const r = validateSecretFields({ ...goodSecrets(), secretTag: marker }, 'create');
    expect(JSON.stringify(r)).not.toContain(marker);
  });
});
