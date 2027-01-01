/** @fileoverview pm-v1 web client: registration, two-step unlock (FE-OPB-1,
 * t_2d3834a5) and master-password change (FE-OPB-2, t_a2cc6e9c).
 *
 * Normative reference: architecture/adr/ADR-008-auth-protocol-pm-v1.md (Part C
 * overrides A and B), plus the architect decisions on cards t_2d3834a5 and
 * t_a2cc6e9c.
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
 *    The identifier and the wrapped record (ciphertext, as the server returned
 *    it) are also handed back, for a later password change; they stay in memory.
 *  - Password change (B §1–§3, C §5/§6): prelogin, derive the OLD keys
 *    (oldAuthProof) and the NEW keys from the new password with the SAME salt and
 *    a NEW CSPRNG verifierSecret, move the wrapped vault key from the old to the
 *    new `vaultKey` with `rewrapVaultKey`, then ONE POST /auth/change-password.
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
  rewrapVaultKey,
  unwrapVaultKey,
  wrapVaultKey,
} from '@password-manager/crypto/client'
import { KDF_PARAMS } from '@password-manager/crypto/kdf-params'
import { guardArgon2, isArgon2Unavailable } from '../crypto/argon2Readiness'

// ─── Errors ─────────────────────────────────────────────────────────────────

/**
 * Why an auth call failed. The pages map each kind to one fixed message; the
 * server's response body is never shown (a 401 carries no detail by design,
 * A §3.2).
 */
export type AuthErrorKind =
  | 'invalid-credentials' // 401 from /auth/unlock or /auth/change-password
  // Password change only: the current password failed to open the wrapped vault
  // key locally (AES-GCM tag); nothing was sent, so the server did not count it
  // (ADR-008 C §10, decision t_09a57d85).
  | 'wrong-current-password'
  // Password change only: POST /auth/change-password was sent, but the reply
  // was lost (fetch rejected), a malformed 2xx, or a non-definitive status
  // (e.g. 5xx). The server may have committed the change: the outcome is
  // unknown, not a failure (C §10).
  | 'outcome-unknown'
  | 'rate-limited' // 429 (register: `retryAfterSec` from Retry-After when usable)
  // 403 from /auth/register: the operator set REGISTRATION_ENABLED=false
  // (t_527182b2). Retrying cannot help, so the page says so (t_b60f309d).
  | 'registration-closed'
  | 'conflict' // 409 from /auth/register (email or username taken)
  | 'bad-request' // 400
  | 'network' // fetch rejected
  // The key derivation could not run: the Argon2id WASM module failed to load
  // or compile (CSP, network, old browser), or did not settle within the
  // guard's bound (t_3e3fbc0f). Raised before the register / unlock / change
  // request is sent.
  | 'crypto-unavailable'
  | 'protocol' // malformed reply, unexpected KDF params, unwrap failure
  | 'server' // any other status

export class AuthError extends Error {
  readonly kind: AuthErrorKind
  readonly status?: number
  /**
   * `rate-limited` from /auth/register only: whole seconds from a usable
   * `Retry-After` header (see parseRetryAfter); undefined otherwise.
   */
  readonly retryAfterSec?: number

  constructor(kind: AuthErrorKind, status?: number, retryAfterSec?: number) {
    // Fixed message: never derived from a response body or from user input.
    super(`pm-v1 auth failed: ${kind}`)
    this.name = 'AuthError'
    this.kind = kind
    this.status = status
    this.retryAfterSec = retryAfterSec
  }
}

/** Longest wait shown to the user; anything above is treated as unusable. */
export const MAX_RETRY_AFTER_SEC = 24 * 60 * 60

/**
 * `Retry-After` in the delta-seconds form the API sends (t_527182b2), as a
 * whole number in 1…MAX_RETRY_AFTER_SEC. The HTTP-date form, 0, fractions and
 * implausible values yield undefined: the page then shows a generic message.
 */
export function parseRetryAfter(value: string | null): number | undefined {
  if (value === null) return undefined
  const trimmed = value.trim()
  if (!/^\d{1,6}$/.test(trimmed)) return undefined
  const seconds = Number(trimmed)
  return seconds >= 1 && seconds <= MAX_RETRY_AFTER_SEC ? seconds : undefined
}

/**
 * The one message every form shows for `crypto-unavailable`: generic and
 * non-technical (no library, WASM or CSP detail).
 */
export const CRYPTO_UNAVAILABLE_MESSAGE =
  'Could not prepare encryption in this browser. Reload the page and try again.'

function errorForStatus(status: number): AuthError {
  if (status === 401) return new AuthError('invalid-credentials', status)
  if (status === 429) return new AuthError('rate-limited', status)
  if (status === 409) return new AuthError('conflict', status)
  if (status === 400) return new AuthError('bad-request', status)
  return new AuthError('server', status)
}

/**
 * Statuses from POST /auth/change-password that prove the change was NOT
 * committed: bad request, wrong proof, locked account, rate limit. Every other
 * non-2xx after the request was sent is an unknown outcome (C §10).
 */
const DEFINITIVE_CHANGE_REFUSALS: ReadonlySet<number> = new Set([400, 401, 423, 429])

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

type ClientKeys = Awaited<ReturnType<typeof deriveClientKeys>>

/**
 * `deriveClientKeys` behind the Argon2id guard (t_3e3fbc0f). argon2-browser
 * never settles when its WASM module cannot be prepared; the guard turns that
 * into a rejection, and any derivation failure becomes
 * AuthError('crypto-unavailable'), so the forms leave their busy state with a
 * generic message. A result that arrives after the guard gave up is wiped.
 */
async function deriveKeys(
  masterPassword: string,
  salt: Uint8Array,
  verifierSecret: Uint8Array,
): Promise<ClientKeys> {
  try {
    return await guardArgon2(() => deriveClientKeys(masterPassword, salt, verifierSecret), {
      onLateResult: (late) => late.authProof.fill(0),
    })
  } catch {
    throw new AuthError('crypto-unavailable')
  }
}

/** Fail before any request when the module is already known to be unusable. */
function assertCryptoAvailable(): void {
  if (isArgon2Unavailable()) throw new AuthError('crypto-unavailable')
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
export type AuthPhase = 'prelogin' | 'deriving' | 'registering' | 'unlocking' | 'changing'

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
  const { vaultKey, authProof } = await deriveKeys(input.masterPassword, salt, verifierSecret)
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
  if (res.status === 403) throw new AuthError('registration-closed', res.status)
  if (res.status === 429) {
    throw new AuthError('rate-limited', res.status, parseRetryAfter(res.headers.get('retry-after')))
  }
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

// ─── Prelogin (A §3.1) ──────────────────────────────────────────────────────

interface PreloginParams {
  salt: Uint8Array
  verifierSecret: Uint8Array
}

async function prelogin(fetchImpl: FetchLike, identifier: string): Promise<PreloginParams> {
  const pre = await postJson(fetchImpl, '/auth/prelogin', JSON.stringify({ identifier }))
  if (!pre.ok) throw errorForStatus(pre.status)
  const params = await readJson(pre)
  // deriveClientKeys always uses the frozen KDF_PARAMS; anything else in the
  // reply means this client cannot derive for that account.
  if (!sameKdfParams(params.kdfParams)) throw new AuthError('protocol', pre.status)
  return {
    salt: fromBase64(params.salt, PM_V1_SIZES.salt),
    verifierSecret: fromBase64(params.verifierSecret, PM_V1_SIZES.verifierSecret),
  }
}

// ─── Two-step unlock (A §3) ─────────────────────────────────────────────────

/** Wrapped vault key in its wire form (standard padded base64, A §1.4). This is
 * ciphertext under the password-derived `vaultKey`, not key material. */
export interface WireWrappedVaultKey {
  vaultKeyEncrypted: string
  vaultKeyIv: string
  vaultKeyTag: string
}

/**
 * What a later password change needs from the unlock (FE-OPB-2): the identifier
 * the user unlocked with and the wrapped vault key exactly as /auth/unlock
 * returned it. Kept in the in-memory session only, dropped with it.
 */
export interface SessionAccount {
  identifier: string
  wrappedVaultKey: WireWrappedVaultKey
}

export interface UnlockResult {
  accessToken: string
  refreshToken: string
  expiresIn: number
  /** The unwrapped vault key: non-extractable AES-256-GCM CryptoKey (decision 2). */
  vaultKey: CryptoKey
  /** Identifier + wrapped record, for the password change (memory only). */
  account: SessionAccount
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
  assertCryptoAvailable()

  // Step 1 — prelogin (A §3.1).
  options.onPhase?.('prelogin')
  const { salt, verifierSecret } = await prelogin(fetchImpl, identifier)

  // Client-side derivation (A §1).
  await enterPhase('deriving', options.onPhase)
  const keys = await deriveKeys(masterPassword, salt, verifierSecret)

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
  let wrappedVaultKey: WireWrappedVaultKey
  try {
    vaultKey = await unwrapVaultKey(keys.vaultKey, decodeWrapped(json))
    wrappedVaultKey = {
      vaultKeyEncrypted: json.vaultKeyEncrypted as string,
      vaultKeyIv: json.vaultKeyIv as string,
      vaultKeyTag: json.vaultKeyTag as string,
    }
  } catch {
    throw new AuthError('protocol', res.status)
  }

  return {
    accessToken,
    refreshToken,
    expiresIn,
    vaultKey,
    account: { identifier, wrappedVaultKey },
  }
}

/** Strict decode of the three wrapped-vault-key fields (sizes of A §2.1). */
function decodeWrapped(fields: Partial<Record<keyof WireWrappedVaultKey, unknown>>) {
  return {
    vaultKeyEncrypted: fromBase64(fields.vaultKeyEncrypted, PM_V1_SIZES.vaultKey),
    vaultKeyIv: fromBase64(fields.vaultKeyIv, PM_V1_SIZES.vaultKeyIv),
    vaultKeyTag: fromBase64(fields.vaultKeyTag, PM_V1_SIZES.vaultKeyTag),
  }
}

// ─── Master-password change (B §1–§3, C §5/§6) ─────────────────────────────

export interface ChangePasswordInput {
  /** From the unlock that opened the current session (memory only). */
  account: SessionAccount
  /** As typed; only ever handed to `deriveClientKeys`. */
  oldMasterPassword: string
  /** As typed; only ever handed to `deriveClientKeys`. */
  newMasterPassword: string
}

/** pm-v1 change-password body, ADR-008 C §6 — no password, no key. */
export interface ChangePasswordBody {
  identifier: string
  oldAuthProof: string
  newVerifierSecret: string
  newAuthProof: string
  newVaultKeyEncrypted: string
  newVaultKeyIv: string
  newVaultKeyTag: string
}

/**
 * Change the master password (ADR-008 B §1–§3, C §5/§6). Resolves once the
 * server answered 200; every token of the account is then revoked server-side
 * (B §5), so the caller must end the session and unlock again with the new
 * password. Rejects with AuthError:
 *  - `wrong-current-password` — the old password failed to open the wrapped
 *    vault key locally (AES-GCM tag); no change request is sent at all, so the
 *    caller must bound these attempts itself (ADR-008 C §10);
 *  - `invalid-credentials` — server 401 (wrong proof, lockout);
 *  - `outcome-unknown` — the change request WAS sent but its reply was lost
 *    (fetch rejected), was a malformed 2xx, or was any non-2xx other than the
 *    definitive 400/401/423/429 (e.g. a proxy 502/503/504): the server may
 *    have committed the change (C §10). Never report this as "not changed";
 *  - `rate-limited`, `bad-request`, `server` (423) for the definitive
 *    refusals; `network` and `protocol` only before the change request.
 */
export async function changeMasterPassword(
  input: ChangePasswordInput,
  options: AuthOptions = {},
): Promise<void> {
  const fetchImpl = options.fetch ?? defaultFetch
  const { identifier, wrappedVaultKey } = input.account
  assertCryptoAvailable()

  // Current salt + verifierSecret (A §3.1). The salt stays the same (B §2).
  options.onPhase?.('prelogin')
  const { salt, verifierSecret } = await prelogin(fetchImpl, identifier)
  const wrapped = decodeWrapped(wrappedVaultKey)

  await enterPhase('deriving', options.onPhase)
  // B §1: old keys from the OLD password — oldAuthProof + old vaultKey.
  const oldKeys = await deriveKeys(input.oldMasterPassword, salt, verifierSecret)
  let newKeys: ClientKeys | undefined
  try {
    // B §3: a NEW verifierSecret (32 B CSPRNG); new keys from the NEW password,
    // same salt and KDF_PARAMS (B §2, C §5).
    const newVerifierSecret = randomBytes(PM_V1_SIZES.verifierSecret)
    newKeys = await deriveKeys(input.newMasterPassword, salt, newVerifierSecret)

    // B §2 (architect decision, t_a2cc6e9c): move the wrapped vault key from the
    // old vaultKey to the new one. A wrong old password fails here, on the
    // AES-GCM tag, before anything is sent.
    let rewrapped
    try {
      rewrapped = await rewrapVaultKey(oldKeys.vaultKey, newKeys.vaultKey, wrapped)
    } catch {
      throw new AuthError('wrong-current-password')
    }

    // C §6: ONE request carrying the old proof and every new value.
    const body: ChangePasswordBody = {
      identifier,
      oldAuthProof: toBase64(oldKeys.authProof),
      newVerifierSecret: toBase64(newVerifierSecret),
      newAuthProof: toBase64(newKeys.authProof),
      newVaultKeyEncrypted: toBase64(rewrapped.vaultKeyEncrypted),
      newVaultKeyIv: toBase64(rewrapped.vaultKeyIv),
      newVaultKeyTag: toBase64(rewrapped.vaultKeyTag),
    }
    oldKeys.authProof.fill(0)
    newKeys.authProof.fill(0)

    options.onPhase?.('changing')
    // From here on the request may have reached the server and been committed
    // (C §10): only a well-formed 2xx or a DEFINITIVE refusal (400, 401, 423,
    // 429) is a known outcome. Anything else — a lost reply, a malformed 2xx,
    // any 5xx (a proxy 502/503/504 can arrive after the server committed), any
    // other status — is an UNKNOWN outcome, never a failure (QA condition on
    // t_09a57d85).
    let res: Response
    try {
      res = await postJson(fetchImpl, '/auth/change-password', JSON.stringify(body))
    } catch {
      throw new AuthError('outcome-unknown')
    }
    if (!res.ok) {
      if (DEFINITIVE_CHANGE_REFUSALS.has(res.status)) throw errorForStatus(res.status)
      throw new AuthError('outcome-unknown', res.status)
    }
    let json: Record<string, unknown>
    try {
      json = await readJson(res)
    } catch {
      throw new AuthError('outcome-unknown', res.status)
    }
    if (
      typeof json.id !== 'string' ||
      typeof json.email !== 'string' ||
      typeof json.username !== 'string'
    ) {
      throw new AuthError('outcome-unknown', res.status)
    }
  } finally {
    oldKeys.authProof.fill(0)
    newKeys?.authProof.fill(0)
  }
}
