// @vitest-environment node
/**
 * Unit tests for the pm-v1 web password change (FE-OPB-2, t_a2cc6e9c) — REAL crypto.
 *
 * Normative reference: ADR-008 Part B §1–§3 + Part C §5/§6 (C overrides A and B),
 * and the architect decision on t_a2cc6e9c (re-wrap with `rewrapVaultKey`).
 *
 * Runs the shipped `@password-manager/crypto/client` (Argon2id → HKDF →
 * authProof, AES-GCM wrap/rewrap/unwrap) under Node's WebCrypto. Only the HTTP
 * layer is replaced, by a minimal in-test server over one registered account.
 *
 * Covers:
 *  - AC1: prelogin, then ONE POST /auth/change-password with exactly the C §6
 *    body; old/new material derived client-side with the SAME salt and a NEW
 *    CSPRNG verifierSecret; vault key re-wrapped (same functional key, new IV);
 *    no request carries either master password.
 *  - AC3: wrong old password (detected client-side by the AES-GCM tag, no
 *    change request sent → `wrong-current-password`); server 401 mapped to
 *    the generic error.
 *  - Error mapping (429 / network / unexpected KDF params before the request;
 *    malformed 2xx, lost reply after a commit, 504 → `outcome-unknown`,
 *    ADR-008 C §10, t_5ab15091).
 *
 * AR-4: synthetic data only (example.test identities, generated passwords).
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { deriveClientKeys, unwrapVaultKey } from '@password-manager/crypto/client'
import { KDF_PARAMS } from '@password-manager/crypto/kdf-params'
import {
  AuthError,
  buildRegisterBody,
  changeMasterPassword,
  fromBase64,
  toBase64,
  unlockAccount,
  type AuthPhase,
  type FetchLike,
  type RegisterBody,
  type SessionAccount,
} from './pmV1'

const SLOW = 60_000

const OLD_PW = 'synthetic-old-master-Pässword-41c2'
const NEW_PW = 'synthetic-new-master-Pässword-9e07'
const WRONG_PW = 'synthetic-wrong-master-password-0000'
const EMAIL = 'pmv1-change@example.test'
const USERNAME = 'pmv1change'

afterEach(() => {
  vi.restoreAllMocks()
})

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

function expectNoPasswordIn(calls: Captured[], ...passwords: string[]) {
  expect(calls.length).toBeGreaterThan(0)
  for (const call of calls) {
    const haystack = [
      call.url,
      typeof call.init?.body === 'string' ? call.init.body : '',
      JSON.stringify(call.init?.headers ?? {}),
    ].join('\n')
    for (const password of passwords) {
      for (const form of passwordForms(password)) expect(haystack).not.toContain(form)
    }
  }
}

async function aesRoundTrip(encryptKey: CryptoKey, decryptKey: CryptoKey): Promise<boolean> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const probe = new TextEncoder().encode('pm-v1 change-password probe')
  const sealed = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, encryptKey, probe)
  try {
    const opened = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      decryptKey,
      sealed,
    )
    return new TextDecoder().decode(opened) === 'pm-v1 change-password probe'
  } catch {
    return false
  }
}

/**
 * Minimal pm-v1 server over one account (A §3, B §1–§4, C §6). The real server
 * stores HMAC(serverSalt, authProof); comparing the proofs directly is
 * equivalent for this client-side test. A successful change replaces the
 * verifierSecret, the proof and the wrapped key, as B §4 does.
 */
function fakeServer(
  account: RegisterBody,
  calls: Captured[],
  opts: { changeStatus?: number } = {},
) {
  const state = { ...account }
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init })
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, string>
    if (url === '/auth/prelogin') {
      const { salt, kdfParams, verifierSecret } = state
      return json(200, { salt, kdfParams, verifierSecret })
    }
    if (url === '/auth/unlock') {
      if (body.identifier !== state.email || body.authProof !== state.authProof) {
        return json(401, { error: 'Invalid credentials' })
      }
      return json(200, {
        accessToken: 'tok-a',
        refreshToken: 'ref-a',
        expiresIn: 900,
        tokenType: 'Bearer',
        vaultKeyEncrypted: state.vaultKeyEncrypted,
        vaultKeyIv: state.vaultKeyIv,
        vaultKeyTag: state.vaultKeyTag,
      })
    }
    if (url === '/auth/change-password') {
      if (opts.changeStatus) return json(opts.changeStatus, { error: 'Invalid credentials' })
      if (body.identifier !== state.email || body.oldAuthProof !== state.authProof) {
        return json(401, { error: 'Invalid credentials' })
      }
      const {
        newVerifierSecret: nextSecret,
        newAuthProof,
        newVaultKeyEncrypted,
        newVaultKeyIv,
        newVaultKeyTag,
      } = body
      Object.assign(state, {
        verifierSecret: nextSecret,
        authProof: newAuthProof,
        vaultKeyEncrypted: newVaultKeyEncrypted,
        vaultKeyIv: newVaultKeyIv,
        vaultKeyTag: newVaultKeyTag,
      })
      return json(200, {
        id: 'id-1',
        email: state.email,
        username: state.username,
        kdfParams: { ...KDF_PARAMS },
      })
    }
    return json(404, {})
  }
  return { fetchImpl, state }
}

// One registration + one unlock shared by the tests (each is an Argon2id run).
let fixturePromise: Promise<{ account: RegisterBody; session: SessionAccount; vaultKey: CryptoKey }>
function fixture() {
  fixturePromise ??= (async () => {
    const account = await buildRegisterBody({
      email: EMAIL,
      username: USERNAME,
      masterPassword: OLD_PW,
    })
    const { fetchImpl } = fakeServer(account, [])
    const unlocked = await unlockAccount(EMAIL, OLD_PW, { fetch: fetchImpl })
    return { account, session: unlocked.account, vaultKey: unlocked.vaultKey }
  })()
  return fixturePromise
}

describe('unlockAccount keeps what a later password change needs (memory only)', () => {
  it(
    'returns the identifier and the wrapped vault key exactly as the unlock reply carried it',
    async () => {
      const { account, session } = await fixture()
      expect(session).toEqual({
        identifier: EMAIL,
        wrappedVaultKey: {
          vaultKeyEncrypted: account.vaultKeyEncrypted,
          vaultKeyIv: account.vaultKeyIv,
          vaultKeyTag: account.vaultKeyTag,
        },
      })
    },
    SLOW,
  )
})

describe('changeMasterPassword — happy path (AC1, ADR-008 B §1–§3, C §5/§6)', () => {
  it(
    'sends prelogin then ONE change-password request with exactly the C §6 body, and no password',
    async () => {
      const { account, session } = await fixture()
      const calls: Captured[] = []
      const { fetchImpl } = fakeServer(account, calls)
      const phases: AuthPhase[] = []

      await changeMasterPassword(
        { account: session, oldMasterPassword: OLD_PW, newMasterPassword: NEW_PW },
        { fetch: fetchImpl, onPhase: (p) => phases.push(p) },
      )

      expect(calls.map((c) => `${c.init?.method} ${c.url}`)).toEqual([
        'POST /auth/prelogin',
        'POST /auth/change-password',
      ])
      expect(JSON.parse(String(calls[0].init?.body))).toEqual({ identifier: EMAIL })
      const body = JSON.parse(String(calls[1].init?.body)) as Record<string, string>
      expect(Object.keys(body).sort()).toEqual(
        [
          'identifier',
          'newAuthProof',
          'newVaultKeyEncrypted',
          'newVaultKeyIv',
          'newVaultKeyTag',
          'newVerifierSecret',
          'oldAuthProof',
        ].sort(),
      )
      expect(body.identifier).toBe(EMAIL)
      // Sizes the server enforces (32/32/32/32/12/16), standard padded base64.
      expect(fromBase64(body.oldAuthProof)).toHaveLength(32)
      expect(fromBase64(body.newVerifierSecret)).toHaveLength(32)
      expect(fromBase64(body.newAuthProof)).toHaveLength(32)
      expect(fromBase64(body.newVaultKeyEncrypted)).toHaveLength(32)
      expect(fromBase64(body.newVaultKeyIv)).toHaveLength(12)
      expect(fromBase64(body.newVaultKeyTag)).toHaveLength(16)
      expect(calls[1].init?.headers).toEqual({ 'Content-Type': 'application/json' })

      expectNoPasswordIn(calls, OLD_PW, NEW_PW)
      expect(phases).toEqual(['prelogin', 'deriving', 'changing'])
    },
    SLOW,
  )

  it(
    'derives oldAuthProof from the OLD password and newAuthProof from the NEW one, same salt, new random verifierSecret',
    async () => {
      const { account, session } = await fixture()
      const calls: Captured[] = []
      const { fetchImpl } = fakeServer(account, calls)
      const real = globalThis.crypto.getRandomValues.bind(globalThis.crypto)
      const draws: Uint8Array[] = []
      vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(
        <T extends ArrayBufferView | null>(array: T): T => {
          const out = real(array as unknown as Uint8Array<ArrayBuffer>) as unknown as T
          draws.push(new Uint8Array(out as unknown as Uint8Array))
          return out
        },
      )

      await changeMasterPassword(
        { account: session, oldMasterPassword: OLD_PW, newMasterPassword: NEW_PW },
        { fetch: fetchImpl },
      )
      const body = JSON.parse(String(calls[1].init?.body)) as Record<string, string>

      // oldAuthProof = HMAC(oldAuthVerifierKey, current verifierSecret) — the
      // registered proof (B §1).
      expect(body.oldAuthProof).toBe(account.authProof)
      // newVerifierSecret: a fresh 32-byte CSPRNG draw (B §3), different from
      // the current one.
      expect(draws.some((d) => d.byteLength === 32 && toBase64(d) === body.newVerifierSecret)).toBe(
        true,
      )
      expect(body.newVerifierSecret).not.toBe(account.verifierSecret)
      // newAuthProof from the NEW password, same salt (B §2, C §5), new secret.
      const salt = fromBase64(account.salt, 16)
      const expected = await deriveClientKeys(NEW_PW, salt, fromBase64(body.newVerifierSecret, 32))
      expect(toBase64(expected.authProof)).toBe(body.newAuthProof)
    },
    SLOW,
  )

  it(
    're-wraps the SAME vault key under the new password (fresh IV); the old password no longer opens it',
    async () => {
      const { account, session, vaultKey } = await fixture()
      const calls: Captured[] = []
      const { fetchImpl } = fakeServer(account, calls)

      await changeMasterPassword(
        { account: session, oldMasterPassword: OLD_PW, newMasterPassword: NEW_PW },
        { fetch: fetchImpl },
      )
      const body = JSON.parse(String(calls[1].init?.body)) as Record<string, string>
      expect(body.newVaultKeyIv).not.toBe(account.vaultKeyIv)
      expect(body.newVaultKeyEncrypted).not.toBe(account.vaultKeyEncrypted)

      const salt = fromBase64(account.salt, 16)
      const newKeys = await deriveClientKeys(NEW_PW, salt, fromBase64(body.newVerifierSecret, 32))
      const wrapped = {
        vaultKeyEncrypted: fromBase64(body.newVaultKeyEncrypted, 32),
        vaultKeyIv: fromBase64(body.newVaultKeyIv, 12),
        vaultKeyTag: fromBase64(body.newVaultKeyTag, 16),
      }
      const after = await unwrapVaultKey(newKeys.vaultKey, wrapped)
      // Same functional key as the session key unwrapped before the change.
      expect(await aesRoundTrip(vaultKey, after)).toBe(true)
      expect(await aesRoundTrip(after, vaultKey)).toBe(true)

      const oldKeys = await deriveClientKeys(OLD_PW, salt, fromBase64(account.verifierSecret, 32))
      await expect(unwrapVaultKey(oldKeys.vaultKey, wrapped)).rejects.toThrow()
    },
    SLOW,
  )

  it(
    'after the change, unlock works with the new password and fails with the old one',
    async () => {
      const { account, session, vaultKey } = await fixture()
      const { fetchImpl } = fakeServer(account, [])
      await changeMasterPassword(
        { account: session, oldMasterPassword: OLD_PW, newMasterPassword: NEW_PW },
        { fetch: fetchImpl },
      )
      const again = await unlockAccount(EMAIL, NEW_PW, { fetch: fetchImpl })
      expect(await aesRoundTrip(vaultKey, again.vaultKey)).toBe(true)
      await expect(unlockAccount(EMAIL, OLD_PW, { fetch: fetchImpl })).rejects.toMatchObject({
        kind: 'invalid-credentials',
        status: 401,
      })
    },
    2 * SLOW,
  )
})

describe('changeMasterPassword — failures (AC3)', () => {
  it(
    'a wrong old password is caught client-side by the AES-GCM tag: generic error, NO change request sent',
    async () => {
      const { account, session } = await fixture()
      const calls: Captured[] = []
      const { fetchImpl } = fakeServer(account, calls)

      const err = await changeMasterPassword(
        { account: session, oldMasterPassword: WRONG_PW, newMasterPassword: NEW_PW },
        { fetch: fetchImpl },
      ).catch((e: unknown) => e)

      expect(err).toBeInstanceOf(AuthError)
      // Its own kind: nothing was sent, so the server did not count it; the page
      // bounds these attempts (ADR-008 C §10, t_5ab15091).
      expect((err as AuthError).kind).toBe('wrong-current-password')
      expect((err as AuthError).message).toBe('pm-v1 auth failed: wrong-current-password')
      expect(calls.map((c) => c.url)).toEqual(['/auth/prelogin'])
      expectNoPasswordIn(calls, WRONG_PW, NEW_PW)
    },
    SLOW,
  )

  it(
    'a server 401 maps to the generic invalid-credentials error (body never surfaced)',
    async () => {
      const { account, session } = await fixture()
      const calls: Captured[] = []
      const { fetchImpl } = fakeServer(account, calls, { changeStatus: 401 })

      const err = await changeMasterPassword(
        { account: session, oldMasterPassword: OLD_PW, newMasterPassword: NEW_PW },
        { fetch: fetchImpl },
      ).catch((e: unknown) => e)

      expect(err).toBeInstanceOf(AuthError)
      expect(err).toMatchObject({ kind: 'invalid-credentials', status: 401 })
      expect((err as Error).message).not.toContain('Invalid credentials')
      expect(calls.map((c) => c.url)).toEqual(['/auth/prelogin', '/auth/change-password'])
    },
    SLOW,
  )

  it('maps a prelogin 429 to rate-limited and a rejected fetch to network, before any derivation', async () => {
    const session: SessionAccount = {
      identifier: EMAIL,
      wrappedVaultKey: {
        vaultKeyEncrypted: toBase64(new Uint8Array(32)),
        vaultKeyIv: toBase64(new Uint8Array(12)),
        vaultKeyTag: toBase64(new Uint8Array(16)),
      },
    }
    const input = { account: session, oldMasterPassword: OLD_PW, newMasterPassword: NEW_PW }
    await expect(
      changeMasterPassword(input, { fetch: async () => json(429, {}) }),
    ).rejects.toMatchObject({ kind: 'rate-limited', status: 429 })
    await expect(
      changeMasterPassword(input, {
        fetch: async () => {
          throw new TypeError('offline')
        },
      }),
    ).rejects.toMatchObject({ kind: 'network' })
  })

  it('refuses unexpected KDF parameters from prelogin (protocol), before any derivation', async () => {
    const session: SessionAccount = {
      identifier: EMAIL,
      wrappedVaultKey: {
        vaultKeyEncrypted: toBase64(new Uint8Array(32)),
        vaultKeyIv: toBase64(new Uint8Array(12)),
        vaultKeyTag: toBase64(new Uint8Array(16)),
      },
    }
    const calls: Captured[] = []
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ url, init })
      return json(200, {
        salt: toBase64(new Uint8Array(16)),
        kdfParams: { ...KDF_PARAMS, memory: 1024 },
        verifierSecret: toBase64(new Uint8Array(32)),
      })
    }
    await expect(
      changeMasterPassword(
        { account: session, oldMasterPassword: OLD_PW, newMasterPassword: NEW_PW },
        { fetch: fetchImpl },
      ),
    ).rejects.toMatchObject({ kind: 'protocol' })
    expect(calls.map((c) => c.url)).toEqual(['/auth/prelogin'])
  })

  it(
    'a malformed 200 reply is an UNKNOWN outcome, not a failure (C §10)',
    async () => {
      const { account, session } = await fixture()
      const { fetchImpl: inner } = fakeServer(account, [])
      const fetchImpl: FetchLike = async (url, init) =>
        url === '/auth/change-password' ? json(200, { id: 1 }) : inner(url, init)
      await expect(
        changeMasterPassword(
          { account: session, oldMasterPassword: OLD_PW, newMasterPassword: NEW_PW },
          { fetch: fetchImpl },
        ),
      ).rejects.toMatchObject({ kind: 'outcome-unknown', status: 200 })
    },
    SLOW,
  )

  it(
    'a reply lost AFTER the server committed the change is an UNKNOWN outcome; the change did happen',
    async () => {
      const { account, session, vaultKey } = await fixture()
      const calls: Captured[] = []
      const { fetchImpl: inner } = fakeServer(account, calls)
      // The request reaches the server (which commits), then the reply is lost.
      const fetchImpl: FetchLike = async (url, init) => {
        const res = await inner(url, init)
        if (url === '/auth/change-password') throw new TypeError('connection reset')
        return res
      }
      await expect(
        changeMasterPassword(
          { account: session, oldMasterPassword: OLD_PW, newMasterPassword: NEW_PW },
          { fetch: fetchImpl },
        ),
      ).rejects.toMatchObject({ kind: 'outcome-unknown' })
      expect(calls.map((c) => c.url)).toEqual(['/auth/prelogin', '/auth/change-password'])
      // Which is why the page must not say "not changed": the new password unlocks.
      const again = await unlockAccount(EMAIL, NEW_PW, { fetch: inner })
      expect(await aesRoundTrip(vaultKey, again.vaultKey)).toBe(true)
    },
    2 * SLOW,
  )

  it(
    'a 504 after the request was sent is an UNKNOWN outcome (a proxy can answer after a commit)',
    async () => {
      const { account, session } = await fixture()
      const { fetchImpl } = fakeServer(account, [], { changeStatus: 504 })
      await expect(
        changeMasterPassword(
          { account: session, oldMasterPassword: OLD_PW, newMasterPassword: NEW_PW },
          { fetch: fetchImpl },
        ),
      ).rejects.toMatchObject({ kind: 'outcome-unknown', status: 504 })
    },
    SLOW,
  )
})
