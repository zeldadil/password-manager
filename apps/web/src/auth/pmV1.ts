/** @fileoverview pm-v1 web client: registration and two-step unlock (FE-OPB-1, t_2d3834a5).
 *
 * Normative reference: architecture/adr/ADR-008-auth-protocol-pm-v1.md (Part C
 * overrides A and B), plus the architect decisions on card t_2d3834a5.
 *
 *  - Registration (A §2.1): the client draws `salt` (16 B), `verifierSecret`
 *    (32 B) and the plaintext vault key (32 B) from the CSPRNG
 *    (`crypto.getRandomValues`), derives `vaultKey` + `authProof` through
 *    `deriveClientKeys`, wraps the vault key with `wrapVaultKey`, zeroes the
 *    plaintext buffer right after wrapping, then POSTs the A §2.1 body.
 *  - Unlock (A §3): POST /auth/prelogin, derive from the returned salt and
 *    verifierSecret, POST /auth/unlock with `{ identifier, authProof }`, then
 *    unwrap the returned vault key LOCALLY with `unwrapVaultKey`. The result is a
 *    non-extractable CryptoKey; no raw key bytes ever reach this module's callers.
 *
 * No cryptographic construction lives here: every primitive is a call into
 * `@password-manager/crypto/client` (BE-OPB-1, ba14898). This module only does
 * the wire encoding (standard padded base64, A §1.4) and the HTTP calls.
 *
 * Secrets: the master password is passed to `deriveClientKeys` and nowhere else;
 * it is never part of a request body, a URL, a header, an error or a log line.
 * `authProof` is zeroed once it has been serialised. Nothing is persisted.
 */

import {
  PM_V1_SIZES,
  deriveClientKeys,
  unwrapVaultKey,
  wrapVaultKey,
} from '@password-manager/crypto/client'
import { KDF_PARAMS } from '@password-manager/crypto/kdf-params'

// ─── Errors ─────────────────────────────────────────────────────────────────

/**
 * Why an auth call failed. The pages map each kind to one fixed message; the
 * server's response body is never shown (a 401 carries no detail by design,
 * A §3.2).
 */
export type AuthErrorKind =
  | 'invalid-credentials' // 401 from /auth/unlock
  | 'rate-limited' // 429
  | 'conflict' // 409 from /auth/register (email or username taken)
  | 'bad-request' // 400
  | 'network' // fetch rejected
  | 'protocol' // malformed reply, unexpected KDF params, unwrap failure
  | 'server' // any other status

export class AuthError extends Error {
  readonly kind: AuthErrorKind
  readonly status?: number

  constructor(kind: AuthErrorKind, status?: number) {
    // Fixed message: never derived from a response body or from user input.
    super(`pm-v1 auth failed: ${kind}`)
    this.name = 'AuthError'
    this.kind = kind
    this.status = status
  }
}

function errorForStatus(status: number): AuthError {
  if (status === 401) return new AuthError('invalid-credentials', status)
  if (status === 429) return new AuthError('rate-limited', status)
  if (status === 409) return new AuthError('conflict', status)
  if (status === 400) return new AuthError('bad-request', status)
  return new AuthError('server', status)
}

// ─── Wire encoding (A §1.4: standard alphabet, with padding) ────────────────

const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

/** Strict standard-base64 decode; throws AuthError('protocol') on a malformed
 * value or a length other than `expectedLength`. */
export function fromBase64(value: unknown, expectedLength?: number): Uint8Array {
  if (typeof value !== 'string' || !BASE64_RE.test(value)) throw new AuthError('protocol')
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  if (expectedLength !== undefined && bytes.length !== expectedLength) {
    throw new AuthError('protocol')
  }
  return bytes
}

function randomBytes(length: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(length))
}

/**
 * Let the browser paint before Argon2id starts. argon2-browser computes on the
 * main thread and blocks it for seconds once its WASM module is loaded, so a
 * "deriving" status set just before the call would never reach the screen.
 * requestAnimationFrame runs right before the next paint; the setTimeout after
 * it resumes once that paint is done. Without rAF (Node), a macrotask suffices.
 */
function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof globalThis.requestAnimationFrame === 'function') {
      globalThis.requestAnimationFrame(() => setTimeout(resolve, 0))
    } else {
      setTimeout(resolve, 0)
    }
  })
}

async function enterPhase(phase: AuthPhase, onPhase?: (phase: AuthPhase) => void): Promise<void> {
  if (!onPhase) return
  onPhase(phase)
  if (phase === 'deriving') await nextPaint()
}

function sameKdfParams(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  const expected = KDF_PARAMS as Record<string, unknown>
  const keys = Object.keys(expected)
  return (
    Object.keys(record).length === keys.length && keys.every((key) => record[key] === expected[key])
  )
}

// ─── HTTP ───────────────────────────────────────────────────────────────────

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

const defaultFetch: FetchLike = (input, init) => globalThis.fetch(input, init)

async function postJson(fetchImpl: FetchLike, url: string, body: string): Promise<Response> {
  try {
    return await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    })
  } catch {
    throw new AuthError('network')
  }
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await res.json()
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // fall through
  }
  throw new AuthError('protocol', res.status)
}

// ─── Registration (A §2) ────────────────────────────────────────────────────

/** Progress reported to the UI. `deriving` covers Argon2id, which takes seconds. */
export type AuthPhase = 'prelogin' | 'deriving' | 'registering' | 'unlocking'

export interface AuthOptions {
  onPhase?: (phase: AuthPhase) => void
  fetch?: FetchLike
}

export interface RegisterInput {
  email: string
  username: string
  masterPassword: string
}

export interface RegisteredAccount {
  id: string
  email: string
  username: string
}

/** pm-v1 registration body, ADR-008 A §2.1 — no master-password field. */
export interface RegisterBody {
  email: string
  username: string
  salt: string
  kdfParams: typeof KDF_PARAMS
  verifierSecret: string
  authProof: string
  vaultKeyEncrypted: string
  vaultKeyIv: string
  vaultKeyTag: string
}

/** Build the A §2.1 body. Exported for tests; `registerAccount` is the UI entry point. */
export async function buildRegisterBody(
  input: RegisterInput,
  onPhase?: (phase: AuthPhase) => void,
): Promise<RegisterBody> {
  const salt = randomBytes(PM_V1_SIZES.salt)
  const verifierSecret = randomBytes(PM_V1_SIZES.verifierSecret)

  await enterPhase('deriving', onPhase)
  const { vaultKey, authProof } = await deriveClientKeys(input.masterPassword, salt, verifierSecret)
  try {
    // Architect decision 1 (t_2d3834a5): the vault key is 32 RANDOM bytes drawn
    // once, at registration — it is not derived from the password. Zero the
    // buffer immediately after wrapping.
    const plaintextVaultKey = randomBytes(PM_V1_SIZES.vaultKey)
    let wrapped
    try {
      wrapped = await wrapVaultKey(vaultKey, plaintextVaultKey)
    } finally {
      plaintextVaultKey.fill(0)
    }

    return {
      email: input.email,
      username: input.username,
      salt: toBase64(salt),
      kdfParams: { ...KDF_PARAMS },
      verifierSecret: toBase64(verifierSecret),
      authProof: toBase64(authProof),
      vaultKeyEncrypted: toBase64(wrapped.vaultKeyEncrypted),
      vaultKeyIv: toBase64(wrapped.vaultKeyIv),
      vaultKeyTag: toBase64(wrapped.vaultKeyTag),
    }
  } finally {
    authProof.fill(0)
  }
}

/** Register a pm-v1 account (A §2). Resolves with the 201 body; rejects with AuthError. */
export async function registerAccount(
  input: RegisterInput,
  options: AuthOptions = {},
): Promise<RegisteredAccount> {
  const fetchImpl = options.fetch ?? defaultFetch
  const body = await buildRegisterBody(input, options.onPhase)

  options.onPhase?.('registering')
  const res = await postJson(fetchImpl, '/auth/register', JSON.stringify(body))
  if (!res.ok) throw errorForStatus(res.status)

  const json = await readJson(res)
  if (
    typeof json.id !== 'string' ||
    typeof json.email !== 'string' ||
    typeof json.username !== 'string'
  ) {
    throw new AuthError('protocol', res.status)
  }
  return { id: json.id, email: json.email, username: json.username }
}

// ─── Two-step unlock (A §3) ─────────────────────────────────────────────────

export interface UnlockResult {
  accessToken: string
  refreshToken: string
  expiresIn: number
  /** The unwrapped vault key: non-extractable AES-256-GCM CryptoKey (decision 2). */
  vaultKey: CryptoKey
}

/**
 * Prelogin → client derivation → unlock → local unwrap (A §3.1, §3.2).
 *
 * @param identifier     email or username, as typed (the server lowercases and trims)
 * @param masterPassword as typed; only ever handed to `deriveClientKeys`
 */
export async function unlockAccount(
  identifier: string,
  masterPassword: string,
  options: AuthOptions = {},
): Promise<UnlockResult> {
  const fetchImpl = options.fetch ?? defaultFetch

  // Step 1 — prelogin (A §3.1).
  options.onPhase?.('prelogin')
  const pre = await postJson(fetchImpl, '/auth/prelogin', JSON.stringify({ identifier }))
  if (!pre.ok) throw errorForStatus(pre.status)
  const params = await readJson(pre)
  // deriveClientKeys always uses the frozen KDF_PARAMS; anything else in the
  // reply means this client cannot derive for that account.
  if (!sameKdfParams(params.kdfParams)) throw new AuthError('protocol', pre.status)
  const salt = fromBase64(params.salt, PM_V1_SIZES.salt)
  const verifierSecret = fromBase64(params.verifierSecret, PM_V1_SIZES.verifierSecret)

  // Client-side derivation (A §1).
  await enterPhase('deriving', options.onPhase)
  const keys = await deriveClientKeys(masterPassword, salt, verifierSecret)

  // Step 2 — prove (A §3.2).
  options.onPhase?.('unlocking')
  let unlockBody: string
  try {
    unlockBody = JSON.stringify({ identifier, authProof: toBase64(keys.authProof) })
  } finally {
    keys.authProof.fill(0)
  }
  const res = await postJson(fetchImpl, '/auth/unlock', unlockBody)
  if (!res.ok) throw errorForStatus(res.status)

  const json = await readJson(res)
  const { accessToken, refreshToken, expiresIn } = json
  if (
    typeof accessToken !== 'string' ||
    typeof refreshToken !== 'string' ||
    typeof expiresIn !== 'number'
  ) {
    throw new AuthError('protocol', res.status)
  }

  // Local unwrap: the server never holds the plaintext vault key (A §3.2).
  let vaultKey: CryptoKey
  try {
    vaultKey = await unwrapVaultKey(keys.vaultKey, {
      vaultKeyEncrypted: fromBase64(json.vaultKeyEncrypted, PM_V1_SIZES.vaultKey),
      vaultKeyIv: fromBase64(json.vaultKeyIv, PM_V1_SIZES.vaultKeyIv),
      vaultKeyTag: fromBase64(json.vaultKeyTag, PM_V1_SIZES.vaultKeyTag),
    })
  } catch {
    throw new AuthError('protocol', res.status)
  }

  return { accessToken, refreshToken, expiresIn, vaultKey }
}
