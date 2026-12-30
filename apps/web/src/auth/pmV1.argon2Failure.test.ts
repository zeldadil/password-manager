/**
 * pm-v1 client — Argon2id WASM failure (t_3e3fbc0f).
 *
 * argon2-browser never settles when its WASM module cannot be prepared (CSP
 * without 'wasm-unsafe-eval', failed fetch, old browser). Register, unlock and
 * the password change must reject with AuthError('crypto-unavailable') instead
 * of hanging, and must not send the register / unlock / change request.
 *
 * The derivation is mocked (testPmV1.ts) so it can be made to hang exactly like
 * the library does (src/crypto/testArgon2Failure.ts). Synthetic data only.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { deriveClientKeys } from '@password-manager/crypto/client'
import { AuthError, changeMasterPassword, registerAccount, unlockAccount } from './pmV1'
import { FAKE_DERIVED_VAULT_KEY, FAKE_PRELOGIN_BODY, FAKE_WRAPPED_FIELDS } from './testPmV1'
import {
  ARGON2_GUARD_TIMEOUT_MS,
  reportArgon2Ready,
  reportArgon2Unavailable,
  resetArgon2ReadinessForTests,
} from '../crypto/argon2Readiness'
import { never, wasmCompileFailure } from '../crypto/testArgon2Failure'

vi.mock('@password-manager/crypto/client', async (importOriginal) =>
  (await import('./testPmV1')).mockCryptoClient(await importOriginal<object>()),
)

const MASTER_PW = 'guard-test-master-password-01'
const NEW_PW = 'guard-test-master-password-02'
const EMAIL = 'guard-user@example.test'
const USERNAME = 'guarduser'

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** fetch stub that answers prelogin and records every URL it sees. */
function recordingFetch() {
  const urls: string[] = []
  const fetchImpl = vi.fn(async (url: string) => {
    urls.push(url)
    if (url === '/auth/prelogin') return jsonResponse(200, FAKE_PRELOGIN_BODY)
    return jsonResponse(500, {})
  })
  return { urls, fetchImpl }
}

async function expectKind(promise: Promise<unknown>, kind: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error).toBeInstanceOf(AuthError)
  expect((error as AuthError).kind).toBe(kind)
}

const account = { identifier: EMAIL, wrappedVaultKey: { ...FAKE_WRAPPED_FIELDS } }

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetArgon2ReadinessForTests()
  document.head.querySelectorAll('script').forEach((s) => s.remove())
})

describe('pm-v1 — Argon2id WASM failure rejects instead of hanging', () => {
  it('register: a WASM compile failure rejects with crypto-unavailable; nothing is POSTed', async () => {
    vi.mocked(deriveClientKeys).mockImplementationOnce(() => wasmCompileFailure())
    const { urls, fetchImpl } = recordingFetch()

    await expectKind(
      registerAccount(
        { email: EMAIL, username: USERNAME, masterPassword: MASTER_PW },
        {
          fetch: fetchImpl,
        },
      ),
      'crypto-unavailable',
    )
    expect(urls).toEqual([])
  })

  it('register: a derivation that never settles is cut off by the bound', async () => {
    vi.useFakeTimers()
    vi.mocked(deriveClientKeys).mockImplementationOnce(() => never())
    const { urls, fetchImpl } = recordingFetch()

    const outcome = registerAccount(
      { email: EMAIL, username: USERNAME, masterPassword: MASTER_PW },
      { fetch: fetchImpl },
    ).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(ARGON2_GUARD_TIMEOUT_MS)
    const error = await outcome
    expect(error).toBeInstanceOf(AuthError)
    expect((error as AuthError).kind).toBe('crypto-unavailable')
    expect(urls).toEqual([])
  })

  it('register: any other derivation failure also maps to crypto-unavailable', async () => {
    vi.mocked(deriveClientKeys).mockImplementationOnce(async () => {
      throw new Error('argon2: failed to load the WASM binary')
    })
    const { urls, fetchImpl } = recordingFetch()
    await expectKind(
      registerAccount(
        { email: EMAIL, username: USERNAME, masterPassword: MASTER_PW },
        {
          fetch: fetchImpl,
        },
      ),
      'crypto-unavailable',
    )
    expect(urls).toEqual([])
  })

  it('unlock: a WASM compile failure rejects after prelogin; /auth/unlock is never sent', async () => {
    vi.mocked(deriveClientKeys).mockImplementationOnce(() => wasmCompileFailure())
    const { urls, fetchImpl } = recordingFetch()

    await expectKind(unlockAccount(EMAIL, MASTER_PW, { fetch: fetchImpl }), 'crypto-unavailable')
    expect(urls).toEqual(['/auth/prelogin'])
  })

  it('unlock: once the module is known to be unusable, nothing at all is sent', async () => {
    reportArgon2Unavailable()
    const { urls, fetchImpl } = recordingFetch()

    await expectKind(unlockAccount(EMAIL, MASTER_PW, { fetch: fetchImpl }), 'crypto-unavailable')
    expect(urls).toEqual([])
    expect(vi.mocked(deriveClientKeys)).not.toHaveBeenCalled()
  })

  it('change password: a failure on the first derivation sends no change request', async () => {
    vi.mocked(deriveClientKeys).mockImplementationOnce(() => wasmCompileFailure())
    const { urls, fetchImpl } = recordingFetch()

    await expectKind(
      changeMasterPassword(
        { account, oldMasterPassword: MASTER_PW, newMasterPassword: NEW_PW },
        { fetch: fetchImpl },
      ),
      'crypto-unavailable',
    )
    expect(urls).toEqual(['/auth/prelogin'])
  })

  it('change password: a failure on the second derivation zeroes the first proof and sends nothing more', async () => {
    const oldProof = new Uint8Array(32).fill(9)
    vi.mocked(deriveClientKeys)
      .mockImplementationOnce(async () => ({
        vaultKey: FAKE_DERIVED_VAULT_KEY,
        authProof: oldProof,
      }))
      .mockImplementationOnce(() => wasmCompileFailure())
    const { urls, fetchImpl } = recordingFetch()

    await expectKind(
      changeMasterPassword(
        { account, oldMasterPassword: MASTER_PW, newMasterPassword: NEW_PW },
        { fetch: fetchImpl },
      ),
      'crypto-unavailable',
    )
    expect(urls).toEqual(['/auth/prelogin'])
    expect(oldProof.every((b) => b === 0)).toBe(true)
  })

  it('change password: once the module is known to be unusable, nothing at all is sent', async () => {
    reportArgon2Unavailable()
    const { urls, fetchImpl } = recordingFetch()
    await expectKind(
      changeMasterPassword(
        { account, oldMasterPassword: MASTER_PW, newMasterPassword: NEW_PW },
        { fetch: fetchImpl },
      ),
      'crypto-unavailable',
    )
    expect(urls).toEqual([])
  })

  it('a derivation that completes after the bound has its authProof zeroed, never used', async () => {
    vi.useFakeTimers()
    let deliver!: (keys: { vaultKey: CryptoKey; authProof: Uint8Array }) => void
    vi.mocked(deriveClientKeys).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deliver = resolve
        }),
    )
    const { urls, fetchImpl } = recordingFetch()
    const outcome = unlockAccount(EMAIL, MASTER_PW, { fetch: fetchImpl }).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(ARGON2_GUARD_TIMEOUT_MS + 100)
    expect(((await outcome) as AuthError).kind).toBe('crypto-unavailable')

    const lateProof = new Uint8Array(32).fill(9)
    deliver({ vaultKey: FAKE_DERIVED_VAULT_KEY, authProof: lateProof })
    await vi.advanceTimersByTimeAsync(0)
    expect(lateProof.every((b) => b === 0)).toBe(true)
    expect(urls).toEqual(['/auth/prelogin'])
  })
})

describe('pm-v1 — a ready module never times a derivation out (t_7dda17d1)', () => {
  /** Unlock whose derivation takes `ms` of (fake) time; returns the URLs sent and the outcome. */
  async function unlockWithDerivationOf(ms: number) {
    let deliver!: (keys: { vaultKey: CryptoKey; authProof: Uint8Array }) => void
    vi.mocked(deriveClientKeys).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deliver = resolve
        }),
    )
    const { urls, fetchImpl } = recordingFetch()
    const outcome = unlockAccount(EMAIL, MASTER_PW, { fetch: fetchImpl }).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(ms)
    deliver({ vaultKey: FAKE_DERIVED_VAULT_KEY, authProof: new Uint8Array(32).fill(5) })
    await vi.advanceTimersByTimeAsync(0)
    return { urls, error: await outcome }
  }

  it('unlock: a derivation longer than the bound on a ready module still sends /auth/unlock', async () => {
    vi.useFakeTimers()
    reportArgon2Ready()
    const { urls, error } = await unlockWithDerivationOf(ARGON2_GUARD_TIMEOUT_MS * 3)
    expect(urls).toEqual(['/auth/prelogin', '/auth/unlock'])
    // The stub answers /auth/unlock with a 500: the derivation was not the failure.
    expect((error as AuthError).kind).not.toBe('crypto-unavailable')
  })

  it('negative control: the same derivation before the module is ready is cut off', async () => {
    vi.useFakeTimers()
    const { urls, error } = await unlockWithDerivationOf(ARGON2_GUARD_TIMEOUT_MS * 3)
    expect(urls).toEqual(['/auth/prelogin'])
    expect((error as AuthError).kind).toBe('crypto-unavailable')
  })
})
