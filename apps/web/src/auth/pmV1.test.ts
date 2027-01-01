// @vitest-environment node
/**
 * Unit tests for the pm-v1 web client (FE-OPB-1, t_2d3834a5) — REAL crypto.
 *
 * Runs the shipped `@password-manager/crypto/client` derivation (NFC → Argon2id
 * → HKDF → authProof, AES-GCM wrap/unwrap) under Node's WebCrypto, with the
 * argon2-browser WASM loaded by the crypto package's own Node setup hook. Only
 * the HTTP layer is replaced: a minimal in-test server that answers prelogin and
 * unlock from a registration body exactly as ADR-008 A §3 describes.
 *
 * Covers:
 *  - AC1: register body = ADR-008 A §2.1 key set and byte sizes; salt,
 *    verifierSecret and vault key drawn from crypto.getRandomValues; vault-key
 *    buffer zeroed right after wrapping; no request carries the master password.
 *  - AC2: prelogin → derive → unlock → local unwrap; non-extractable key.
 *  - Error mapping (401 / 409 / 429 / network / malformed replies).
 *
 * AR-4: synthetic data only (example.test identities, generated passwords).
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { KDF_PARAMS } from '@password-manager/crypto/kdf-params'
import { deriveClientKeys, unwrapVaultKey } from '@password-manager/crypto/client'
import {
  AuthError,
  buildRegisterBody,
  fromBase64,
  registerAccount,
  toBase64,
  unlockAccount,
  type AuthPhase,
  type FetchLike,
  type RegisterBody,
} from './pmV1'

// Argon2id at 64 MiB / t=3 takes ~1 s per derivation here.
const SLOW = 30_000

const MASTER_PW = 'synthetic-master-password-Ünïcode-7f3a'
const EMAIL = 'pmv1-unit@example.test'
const USERNAME = 'pmv1unit'

afterEach(() => {
  vi.restoreAllMocks()
})

// ─── Helpers ────────────────────────────────────────────────────────────────

interface Captured {
  url: string
  init?: RequestInit
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Every encoding of the master password a careless client could send. */
function passwordForms(password: string): string[] {
  const utf8 = new TextEncoder().encode(password.normalize('NFC'))
  return [
    password,
    password.normalize('NFC'),
    password.normalize('NFD'),
    toBase64(utf8),
    Array.from(utf8, (b) => b.toString(16).padStart(2, '0')).join(''),
    encodeURIComponent(password),
  ]
}

function expectNoPasswordIn(calls: Captured[], password: string) {
  expect(calls.length).toBeGreaterThan(0)
  for (const call of calls) {
    const haystack = [
      call.url,
      typeof call.init?.body === 'string' ? call.init.body : '',
      JSON.stringify(call.init?.headers ?? {}),
    ].join('\n')
    for (const form of passwordForms(password)) expect(haystack).not.toContain(form)
  }
}

/**
 * Minimal pm-v1 server over one registered account (ADR-008 A §3): prelogin
 * returns the stored salt/verifierSecret; unlock compares authProof with the
 * registered one and returns the wrapped key. (The real server stores only
 * HMAC(serverSalt, authProof); comparing the proof directly is equivalent for
 * this client-side test.)
 */
function fakeServer(account: RegisterBody, calls: Captured[]): FetchLike {
  return async (url, init) => {
    calls.push({ url, init })
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    if (url === '/auth/prelogin') {
      const { salt, kdfParams, verifierSecret } = account
      return json(200, { salt, kdfParams, verifierSecret })
    }
    if (url === '/auth/unlock') {
      if (body.identifier !== account.email || body.authProof !== account.authProof) {
        return json(401, { error: 'Invalid credentials' })
      }
      return json(200, {
        accessToken: 'tok-a',
        refreshToken: 'ref-a',
        expiresIn: 900,
        tokenType: 'Bearer',
        vaultKeyEncrypted: account.vaultKeyEncrypted,
        vaultKeyIv: account.vaultKeyIv,
        vaultKeyTag: account.vaultKeyTag,
      })
    }
    return json(404, {})
  }
}

/** Spy on getRandomValues, keeping a copy of each output at draw time. */
function spyRandom() {
  const draws: { array: Uint8Array; copy: Uint8Array<ArrayBuffer> }[] = []
  const real = globalThis.crypto.getRandomValues.bind(globalThis.crypto)
  vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(
    <T extends ArrayBufferView | null>(array: T): T => {
      const out = real(array as unknown as Uint8Array<ArrayBuffer>) as unknown as T
      const bytes = out as unknown as Uint8Array
      draws.push({ array: bytes, copy: new Uint8Array(bytes) })
      return out
    },
  )
  return draws
}

async function aesRoundTrip(encryptKey: CryptoKey, decryptKey: CryptoKey): Promise<boolean> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const probe = new TextEncoder().encode('pm-v1 round-trip probe')
  const sealed = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, encryptKey, probe)
  try {
    const opened = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      decryptKey,
      sealed,
    )
    return new TextDecoder().decode(opened) === 'pm-v1 round-trip probe'
  } catch {
    return false
  }
}

// ─── Wire encoding ──────────────────────────────────────────────────────────

describe('base64 wire encoding (ADR-008 A §1.4)', () => {
  it('round-trips bytes with the standard padded alphabet', () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255])
    const encoded = toBase64(bytes)
    expect(encoded).toBe('AAEC+vv8/f7/')
    expect(Array.from(fromBase64(encoded, 9))).toEqual(Array.from(bytes))
  })

  it('rejects url-safe, unpadded, non-string and wrong-length values', () => {
    expect(() => fromBase64('-_8=')).toThrow(AuthError)
    expect(() => fromBase64('AAE')).toThrow(AuthError)
    expect(() => fromBase64(42)).toThrow(AuthError)
    expect(() => fromBase64(toBase64(new Uint8Array(15)), 16)).toThrow(AuthError)
  })
})

// ─── Registration (AC1) ─────────────────────────────────────────────────────

describe('registration body (ADR-008 A §2.1)', () => {
  it(
    'has exactly the A §2.1 fields with the A §2.1 byte sizes, and no master-password field',
    async () => {
      const body = await buildRegisterBody({
        email: EMAIL,
        username: USERNAME,
        masterPassword: MASTER_PW,
      })
      expect(Object.keys(body).sort()).toEqual(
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
      )
      expect(body.email).toBe(EMAIL)
      expect(body.username).toBe(USERNAME)
      expect(body.kdfParams).toEqual(KDF_PARAMS)
      expect(fromBase64(body.salt)).toHaveLength(16)
      expect(fromBase64(body.verifierSecret)).toHaveLength(32)
      expect(fromBase64(body.authProof)).toHaveLength(32)
      expect(fromBase64(body.vaultKeyEncrypted)).toHaveLength(32)
      expect(fromBase64(body.vaultKeyIv)).toHaveLength(12)
      expect(fromBase64(body.vaultKeyTag)).toHaveLength(16)
      const serialised = JSON.stringify(body)
      for (const form of passwordForms(MASTER_PW)) expect(serialised).not.toContain(form)
    },
    SLOW,
  )

  it(
    'draws salt, verifierSecret and the vault key from crypto.getRandomValues and zeroes the vault-key buffer after wrapping',
    async () => {
      const draws = spyRandom()
      const body = await buildRegisterBody({
        email: EMAIL,
        username: USERNAME,
        masterPassword: MASTER_PW,
      })

      // salt (16), verifierSecret (32), plaintext vault key (32); wrapVaultKey
      // also draws its own 12-byte IV.
      const sizes = draws.map((d) => d.array.byteLength)
      expect(sizes.slice(0, 3)).toEqual([16, 32, 32])
      const [salt, verifierSecret, vaultKey] = draws
      expect(toBase64(salt.copy)).toBe(body.salt)
      expect(toBase64(verifierSecret.copy)).toBe(body.verifierSecret)

      // Architect decision 1: the plaintext vault key buffer is zeroed right
      // after wrapping…
      expect(vaultKey.array.every((b) => b === 0)).toBe(true)
      // …and it was random (not all-zero) when drawn.
      expect(vaultKey.copy.some((b) => b !== 0)).toBe(true)

      // The wrapped key really is that random key, wrapped under the vaultKey
      // derived from the password (re-derived independently here).
      const keys = await deriveClientKeys(MASTER_PW, salt.copy, verifierSecret.copy)
      expect(toBase64(keys.authProof)).toBe(body.authProof)
      const unwrapped = await unwrapVaultKey(keys.vaultKey, {
        vaultKeyEncrypted: fromBase64(body.vaultKeyEncrypted),
        vaultKeyIv: fromBase64(body.vaultKeyIv),
        vaultKeyTag: fromBase64(body.vaultKeyTag),
      })
      const reference = await globalThis.crypto.subtle.importKey(
        'raw',
        vaultKey.copy,
        'AES-GCM',
        false,
        ['encrypt', 'decrypt'],
      )
      expect(await aesRoundTrip(unwrapped, reference)).toBe(true)
    },
    SLOW,
  )

  it(
    'POSTs the body to /auth/register, reports deriving → registering, and never sends the master password',
    async () => {
      const calls: Captured[] = []
      const phases: AuthPhase[] = []
      const fetchImpl: FetchLike = async (url, init) => {
        calls.push({ url, init })
        return json(201, { id: 'u-1', email: EMAIL, username: USERNAME, kdfParams: KDF_PARAMS })
      }

      const account = await registerAccount(
        { email: EMAIL, username: USERNAME, masterPassword: MASTER_PW },
        { fetch: fetchImpl, onPhase: (p) => phases.push(p) },
      )

      expect(account).toEqual({ id: 'u-1', email: EMAIL, username: USERNAME })
      expect(phases).toEqual(['deriving', 'registering'])
      expect(calls.map((c) => [c.url, c.init?.method])).toEqual([['/auth/register', 'POST']])
      expectNoPasswordIn(calls, MASTER_PW)
    },
    SLOW,
  )

  it.each([
    [409, 'conflict'],
    [400, 'bad-request'],
    [429, 'rate-limited'],
    [500, 'server'],
  ] as const)(
    'maps a %i from /auth/register to AuthError(%s)',
    async (status, kind) => {
      const fetchImpl: FetchLike = async () =>
        json(status, { error: 'detail the UI must not show' })
      await expect(
        registerAccount(
          { email: EMAIL, username: USERNAME, masterPassword: MASTER_PW },
          { fetch: fetchImpl },
        ),
      ).rejects.toMatchObject({ name: 'AuthError', kind })
    },
    SLOW,
  )

  it(
    'maps a 403 from /auth/register (REGISTRATION_ENABLED=false) to AuthError(registration-closed) (t_b60f309d)',
    async () => {
      const fetchImpl: FetchLike = async () =>
        json(403, { error: 'Forbidden', code: 'FORBIDDEN', message: 'detail the UI must not show' })
      await expect(
        registerAccount(
          { email: EMAIL, username: USERNAME, masterPassword: MASTER_PW },
          { fetch: fetchImpl },
        ),
      ).rejects.toMatchObject({ name: 'AuthError', kind: 'registration-closed', status: 403 })
    },
    SLOW,
  )

  it.each([
    ['37', 37],
    [' 5 ', 5],
    ['1', 1],
    ['86400', 86400],
    [null, undefined], // header absent
    ['', undefined],
    ['0', undefined],
    ['-3', undefined],
    ['2.5', undefined],
    ['abc', undefined],
    ['86401', undefined], // implausible: fall back to the generic message
    ['Wed, 21 Oct 2026 07:28:00 GMT', undefined], // HTTP-date form: not used by the API
  ] as const)(
    'a 429 from /auth/register with Retry-After %j carries retryAfterSec=%j (t_b60f309d)',
    async (header, expected) => {
      const fetchImpl: FetchLike = async () =>
        new Response(JSON.stringify({ error: 'Too Many Requests', code: 'RATE_LIMITED' }), {
          status: 429,
          headers: {
            'Content-Type': 'application/json',
            ...(header === null ? {} : { 'Retry-After': header }),
          },
        })
      const outcome = registerAccount(
        { email: EMAIL, username: USERNAME, masterPassword: MASTER_PW },
        { fetch: fetchImpl },
      )
      await expect(outcome).rejects.toMatchObject({ kind: 'rate-limited', status: 429 })
      const err = (await outcome.catch((e: unknown) => e)) as AuthError
      expect(err.retryAfterSec).toBe(expected)
    },
    SLOW,
  )

  it(
    'maps a rejected fetch to AuthError(network)',
    async () => {
      const fetchImpl: FetchLike = async () => {
        throw new TypeError('Failed to fetch')
      }
      await expect(
        registerAccount(
          { email: EMAIL, username: USERNAME, masterPassword: MASTER_PW },
          { fetch: fetchImpl },
        ),
      ).rejects.toMatchObject({ kind: 'network' })
    },
    SLOW,
  )
})

// ─── Two-step unlock (AC2) ──────────────────────────────────────────────────

describe('two-step unlock (ADR-008 A §3)', () => {
  it(
    'prelogin → derive → unlock → local unwrap yields the registered vault key as a non-extractable CryptoKey',
    async () => {
      const draws = spyRandom()
      const account = await buildRegisterBody({
        email: EMAIL,
        username: USERNAME,
        masterPassword: MASTER_PW,
      })
      const plaintextVaultKey = draws[2].copy
      vi.restoreAllMocks()

      const calls: Captured[] = []
      const phases: AuthPhase[] = []
      const result = await unlockAccount(EMAIL, MASTER_PW, {
        fetch: fakeServer(account, calls),
        onPhase: (p) => phases.push(p),
      })

      expect(phases).toEqual(['prelogin', 'deriving', 'unlocking'])
      expect(calls.map((c) => c.url)).toEqual(['/auth/prelogin', '/auth/unlock'])
      expect(JSON.parse(String(calls[0].init?.body))).toEqual({ identifier: EMAIL })
      const unlockBody = JSON.parse(String(calls[1].init?.body)) as Record<string, unknown>
      expect(Object.keys(unlockBody).sort()).toEqual(['authProof', 'identifier'])
      expect(unlockBody.authProof).toBe(account.authProof)
      expectNoPasswordIn(calls, MASTER_PW)

      expect(result.accessToken).toBe('tok-a')
      expect(result.refreshToken).toBe('ref-a')
      expect(result.expiresIn).toBe(900)
      // Architect decision 2: a non-extractable CryptoKey, never raw bytes.
      expect(result.vaultKey).toBeInstanceOf(CryptoKey)
      expect(result.vaultKey.extractable).toBe(false)
      expect(result.vaultKey.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 })
      await expect(globalThis.crypto.subtle.exportKey('raw', result.vaultKey)).rejects.toThrow()

      const reference = await globalThis.crypto.subtle.importKey(
        'raw',
        plaintextVaultKey,
        'AES-GCM',
        false,
        ['encrypt', 'decrypt'],
      )
      expect(await aesRoundTrip(result.vaultKey, reference)).toBe(true)
    },
    SLOW,
  )

  it(
    'the same password in NFD form unlocks an account registered in NFC (ADR-008 C §1)',
    async () => {
      const nfc = 'café-synthétique-ÅÉÎ'.normalize('NFC')
      const account = await buildRegisterBody({
        email: EMAIL,
        username: USERNAME,
        masterPassword: nfc,
      })
      const result = await unlockAccount(EMAIL, nfc.normalize('NFD'), {
        fetch: fakeServer(account, []),
      })
      expect(result.vaultKey.extractable).toBe(false)
    },
    SLOW,
  )

  it(
    'a wrong password gets AuthError(invalid-credentials) from the 401, without sending the password',
    async () => {
      const account = await buildRegisterBody({
        email: EMAIL,
        username: USERNAME,
        masterPassword: MASTER_PW,
      })
      const calls: Captured[] = []
      await expect(
        unlockAccount(EMAIL, 'synthetic-wrong-password-0000', {
          fetch: fakeServer(account, calls),
        }),
      ).rejects.toMatchObject({ kind: 'invalid-credentials', status: 401 })
      expectNoPasswordIn(calls, 'synthetic-wrong-password-0000')
    },
    SLOW,
  )

  it('rejects prelogin parameters other than KDF_PARAMS before deriving or sending anything', async () => {
    const calls: Captured[] = []
    const phases: AuthPhase[] = []
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ url, init })
      return json(200, {
        salt: toBase64(new Uint8Array(16)),
        kdfParams: { ...KDF_PARAMS, memory: 1024 },
        verifierSecret: toBase64(new Uint8Array(32)),
      })
    }
    await expect(
      unlockAccount(EMAIL, MASTER_PW, { fetch: fetchImpl, onPhase: (p) => phases.push(p) }),
    ).rejects.toMatchObject({ kind: 'protocol' })
    expect(calls.map((c) => c.url)).toEqual(['/auth/prelogin'])
    expect(phases).toEqual(['prelogin'])
  })

  it('rejects a malformed prelogin salt as a protocol error', async () => {
    const fetchImpl: FetchLike = async () =>
      json(200, {
        salt: 'not base64!',
        kdfParams: KDF_PARAMS,
        verifierSecret: toBase64(new Uint8Array(32)),
      })
    await expect(unlockAccount(EMAIL, MASTER_PW, { fetch: fetchImpl })).rejects.toMatchObject({
      kind: 'protocol',
    })
  })

  it('maps a 429 from prelogin to AuthError(rate-limited)', async () => {
    const fetchImpl: FetchLike = async () => json(429, { error: 'Too Many Requests' })
    await expect(unlockAccount(EMAIL, MASTER_PW, { fetch: fetchImpl })).rejects.toMatchObject({
      kind: 'rate-limited',
    })
  })

  it('maps a network failure to AuthError(network)', async () => {
    const fetchImpl: FetchLike = async () => {
      throw new TypeError('Failed to fetch')
    }
    await expect(unlockAccount(EMAIL, MASTER_PW, { fetch: fetchImpl })).rejects.toMatchObject({
      kind: 'network',
    })
  })

  it(
    'a 200 whose wrapped key does not unwrap under the derived key is a protocol error (no session)',
    async () => {
      const account = await buildRegisterBody({
        email: EMAIL,
        username: USERNAME,
        masterPassword: MASTER_PW,
      })
      const tampered: RegisterBody = { ...account, vaultKeyTag: toBase64(new Uint8Array(16)) }
      await expect(
        unlockAccount(EMAIL, MASTER_PW, { fetch: fakeServer(tampered, []) }),
      ).rejects.toMatchObject({ kind: 'protocol' })
    },
    SLOW,
  )

  it('AuthError messages never carry server text or user input', () => {
    const err = new AuthError('invalid-credentials', 401)
    expect(err.message).toBe('pm-v1 auth failed: invalid-credentials')
  })
})
