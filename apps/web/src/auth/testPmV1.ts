/**
 * Test-only helpers for the pm-v1 web flows (FE-OPB-1, t_2d3834a5).
 *
 * Imported by unit tests only — production code never imports this file.
 *
 *  - `mockCryptoClient(actual)` — factory body for
 *    `vi.mock('@password-manager/crypto/client', …)`. It replaces the three
 *    expensive / key-producing functions (Argon2id derivation, wrap, unwrap)
 *    with deterministic fakes, so screen tests run in milliseconds. The real
 *    derivation is exercised by `pmV1.test.ts` and by the integration suites
 *    under tests/integration/web/.
 *  - `withPrelogin(inner)` — a fetch stub that answers POST /auth/prelogin with
 *    valid synthetic parameters and hands every other request to `inner`, so
 *    existing per-test fetch sequences (unlock, resources, tags…) are unchanged.
 *
 * All values are synthetic (AR-4): fixed filler bytes, no real secret.
 */

import { vi } from 'vitest'
import { KDF_PARAMS } from '@password-manager/crypto/kdf-params'

function filled(length: number, byte: number): Uint8Array {
  return new Uint8Array(length).fill(byte)
}

function b64(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}

/** Stand-in for a non-extractable CryptoKey (never used for real crypto). */
function fakeKey(label: string): CryptoKey {
  return Object.freeze({
    type: 'secret',
    extractable: false,
    algorithm: { name: 'AES-GCM', length: 256 },
    usages: ['encrypt', 'decrypt'],
    label,
  }) as unknown as CryptoKey
}

export const FAKE_DERIVED_VAULT_KEY = fakeKey('derived-vault-key')
export const FAKE_UNWRAPPED_VAULT_KEY = fakeKey('unwrapped-vault-key')
/** The authProof the mocked derivation produces (32 bytes of 0x09). */
export const FAKE_AUTH_PROOF_B64 = b64(filled(32, 9))

/** Valid A §3.1 prelogin reply. */
export const FAKE_PRELOGIN_BODY = Object.freeze({
  salt: b64(filled(16, 1)),
  kdfParams: { ...KDF_PARAMS },
  verifierSecret: b64(filled(32, 2)),
})

/** Wrapped-vault-key fields of an A §3.2 unlock reply. */
export const FAKE_WRAPPED_FIELDS = Object.freeze({
  vaultKeyEncrypted: b64(filled(32, 3)),
  vaultKeyIv: b64(filled(12, 4)),
  vaultKeyTag: b64(filled(16, 5)),
})

/** A §3.2 200 body with synthetic tokens. */
export function unlockOkBody(overrides: Record<string, unknown> = {}) {
  return {
    accessToken: 'tok',
    refreshToken: 'ref',
    expiresIn: 900,
    tokenType: 'Bearer',
    ...FAKE_WRAPPED_FIELDS,
    ...overrides,
  }
}

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>

/** Answer /auth/prelogin with FAKE_PRELOGIN_BODY; delegate everything else.
 * The prelogin reply is a plain Response-like object (no body stream), so it
 * also resolves under fully fake timers. */
export function withPrelogin(inner: (...args: never[]) => unknown) {
  const prelogin = {
    ok: true,
    status: 200,
    json: async () => ({ ...FAKE_PRELOGIN_BODY }),
  } as unknown as Response
  return vi.fn((input: string, init?: RequestInit) =>
    input === '/auth/prelogin'
      ? Promise.resolve(prelogin)
      : (inner as unknown as FetchFn)(input, init),
  )
}

/** Factory body for `vi.mock('@password-manager/crypto/client', …)`. */
export function mockCryptoClient<T extends object>(actual: T) {
  return {
    ...actual,
    deriveClientKeys: vi.fn(async () => ({
      vaultKey: FAKE_DERIVED_VAULT_KEY,
      authProof: filled(32, 9),
    })),
    wrapVaultKey: vi.fn(async () => ({
      vaultKeyEncrypted: filled(32, 3),
      vaultKeyIv: filled(12, 4),
      vaultKeyTag: filled(16, 5),
    })),
    unwrapVaultKey: vi.fn(async () => FAKE_UNWRAPPED_VAULT_KEY),
    rewrapVaultKey: vi.fn(async () => ({
      vaultKeyEncrypted: filled(32, 6),
      vaultKeyIv: filled(12, 7),
      vaultKeyTag: filled(16, 8),
    })),
  }
}
