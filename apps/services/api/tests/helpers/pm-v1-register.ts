/** @fileoverview pm-v1 test accounts for the auth suites (ADR-008 A §2.1,
 * §3; BE-OPB-3 t_d3d7ac3d, BE-OPB-5 t_ee73a91a). Synthetic data only (AR-4).
 *
 * Builders:
 *
 *  - `syntheticRegisterBody()` — random bytes of the exact A §2.1 sizes. Enough
 *    for every registration test: the server treats all of these fields as
 *    opaque bytes (it never derives, never unwraps).
 *
 *  - `syntheticAccount()` — a synthetic registration body plus the matching
 *    unlock body. Its `authProof` is random: the server only ever computes
 *    HMAC-SHA256(serverSalt, authProof) over it (A §3.2), so a random 32-byte
 *    proof is indistinguishable, server-side, from a derived one. Used by the
 *    suites that only need tokens (folders, tags, resources, lock, refresh, …).
 *
 *  - `derivedAccount()` — REAL client derivation through the merged pm-v1
 *    client (`@password-manager/crypto/client`, BE-OPB-1): NFC → Argon2id →
 *    HKDF → authProof, and the vault key wrapped under the derived vaultKey.
 *    No new construction: the helper only calls the shipped client functions.
 *
 *  - `clientUnlock()` — the full two-step client flow of A §3: prelogin, derive
 *    from the returned salt + verifierSecret, POST /auth/unlock, unwrap the
 *    returned vault key LOCALLY.
 *
 * Proofs and keys built here never reach a log: tests only send them through
 * `server.inject()`.
 */

import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { nextClientIp } from './client-ip';
import { KDF_PARAMS } from '@password-manager/crypto';
import {
  deriveClientKeys,
  unwrapVaultKey,
  wrapVaultKey,
  type ClientCryptoKey,
} from '@password-manager/crypto/client';

export interface PmV1RegisterBody {
  email: string;
  username: string;
  salt: string;
  kdfParams: typeof KDF_PARAMS;
  verifierSecret: string;
  authProof: string;
  vaultKeyEncrypted: string;
  vaultKeyIv: string;
  vaultKeyTag: string;
}

/** pm-v1 unlock body, A §3.2. */
export interface PmV1UnlockBody {
  identifier: string;
  authProof: string;
}

export interface PmV1TestAccount {
  email: string;
  username: string;
  registerBody: PmV1RegisterBody;
  /** base64; the value the client sends at unlock. */
  authProof: string;
  /** A §3.2 body; `identifier` defaults to the email. */
  unlockBody(identifier?: string): PmV1UnlockBody;
}

export interface DerivedTestAccount extends PmV1TestAccount {
  masterPassword: string;
  /** The synthetic plaintext vault key wrapped at registration (test-only). */
  plaintextVaultKey: Uint8Array;
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const randomB64 = (n: number) => randomBytes(n).toString('base64');

/** Random, size-exact pm-v1 registration body (A §2.1). */
export function syntheticRegisterBody(
  identity: { email: string; username: string },
  overrides: Partial<Record<keyof PmV1RegisterBody, unknown>> = {},
): PmV1RegisterBody {
  return {
    email: identity.email,
    username: identity.username,
    salt: randomB64(16),
    kdfParams: { ...KDF_PARAMS },
    verifierSecret: randomB64(32),
    authProof: randomB64(32),
    vaultKeyEncrypted: randomB64(32),
    vaultKeyIv: randomB64(12),
    vaultKeyTag: randomB64(16),
    ...overrides,
  } as PmV1RegisterBody;
}

function toAccount(registerBody: PmV1RegisterBody): PmV1TestAccount {
  const { email, username, authProof } = registerBody;
  return {
    email,
    username,
    registerBody,
    authProof,
    unlockBody: (identifier = email) => ({ identifier, authProof }),
  };
}

/** Synthetic account: random opaque authProof (see file header). */
export function syntheticAccount(identity: { email: string; username: string }): PmV1TestAccount {
  return toAccount(syntheticRegisterBody(identity));
}

/** Real pm-v1 client registration (A §1 + §2.1) through packages/crypto/client. */
export async function derivedAccount(input: {
  email: string;
  username: string;
  masterPassword: string;
}): Promise<DerivedTestAccount> {
  const salt = new Uint8Array(randomBytes(16));
  const verifierSecret = new Uint8Array(randomBytes(32));
  const plaintextVaultKey = new Uint8Array(randomBytes(32));
  const { vaultKey, authProof } = await deriveClientKeys(input.masterPassword, salt, verifierSecret);
  const wrapped = await wrapVaultKey(vaultKey, plaintextVaultKey);
  const registerBody: PmV1RegisterBody = {
    email: input.email,
    username: input.username,
    salt: b64(salt),
    kdfParams: { ...KDF_PARAMS },
    verifierSecret: b64(verifierSecret),
    authProof: b64(authProof),
    vaultKeyEncrypted: b64(wrapped.vaultKeyEncrypted),
    vaultKeyIv: b64(wrapped.vaultKeyIv),
    vaultKeyTag: b64(wrapped.vaultKeyTag),
  };
  const { masterPassword } = input;
  return { ...toAccount(registerBody), masterPassword, plaintextVaultKey };
}

/** POST /auth/register with the account's body; throws unless 201. */
export async function registerAccount(
  server: FastifyInstance,
  account: PmV1TestAccount,
): Promise<{ id: string; email: string; username: string }> {
  const res = await server.inject({
    method: 'POST',
    url: '/auth/register',
    payload: account.registerBody,
    // t_527182b2: own client address per registration (per-IP register limit).
    remoteAddress: nextClientIp(),
  });
  if (res.statusCode !== 201) throw new Error(`register failed: ${res.statusCode}`);
  return res.json();
}

/** POST /auth/unlock with the account's proof; throws unless 200. */
export async function unlockAccount(
  server: FastifyInstance,
  account: PmV1TestAccount,
  identifier?: string,
): Promise<{
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  tokenType: 'Bearer';
  vaultKeyEncrypted: string;
  vaultKeyIv: string;
  vaultKeyTag: string;
}> {
  const res = await server.inject({ method: 'POST', url: '/auth/unlock', payload: account.unlockBody(identifier) });
  if (res.statusCode !== 200) throw new Error(`unlock failed: ${res.statusCode}`);
  return res.json();
}

/** Full client unlock (A §3): prelogin → derive → unlock → local unwrap.
 * `vaultKey` is set only on a 200 whose wrapped key unwraps under the
 * derived key. */
export async function clientUnlock(
  server: FastifyInstance,
  identifier: string,
  masterPassword: string,
  opts: { remoteAddress?: string } = {},
): Promise<{
  preloginStatus: number;
  unlock: Awaited<ReturnType<FastifyInstance['inject']>>;
  vaultKey?: ClientCryptoKey;
}> {
  const pre = await server.inject({
    method: 'POST',
    url: '/auth/prelogin',
    payload: { identifier },
    remoteAddress: opts.remoteAddress,
  });
  const { salt, verifierSecret } = pre.json() as { salt: string; verifierSecret: string };
  const keys = await deriveClientKeys(
    masterPassword,
    new Uint8Array(Buffer.from(salt, 'base64')),
    new Uint8Array(Buffer.from(verifierSecret, 'base64')),
  );
  const unlock = await server.inject({
    method: 'POST',
    url: '/auth/unlock',
    payload: { identifier, authProof: b64(keys.authProof) },
  });
  keys.authProof.fill(0);
  if (unlock.statusCode !== 200) return { preloginStatus: pre.statusCode, unlock };
  const body = unlock.json() as { vaultKeyEncrypted: string; vaultKeyIv: string; vaultKeyTag: string };
  const vaultKey = await unwrapVaultKey(keys.vaultKey, {
    vaultKeyEncrypted: new Uint8Array(Buffer.from(body.vaultKeyEncrypted, 'base64')),
    vaultKeyIv: new Uint8Array(Buffer.from(body.vaultKeyIv, 'base64')),
    vaultKeyTag: new Uint8Array(Buffer.from(body.vaultKeyTag, 'base64')),
  });
  return { preloginStatus: pre.statusCode, unlock, vaultKey };
}

/** True iff `vaultKey` (non-extractable) is the AES-256-GCM key whose raw
 * bytes are `plaintextVaultKey`: encrypt under one, decrypt under the other. */
export async function sameVaultKey(vaultKey: ClientCryptoKey, plaintextVaultKey: Uint8Array): Promise<boolean> {
  const subtle = globalThis.crypto.subtle;
  const reference = await subtle.importKey('raw', new Uint8Array(plaintextVaultKey), 'AES-GCM', false, [
    'decrypt',
  ]);
  const iv = new Uint8Array(randomBytes(12));
  const probe = new Uint8Array(randomBytes(16));
  const sealed = await subtle.encrypt({ name: 'AES-GCM', iv }, vaultKey, probe);
  try {
    const opened = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv }, reference, sealed));
    return Buffer.from(opened).equals(Buffer.from(probe));
  } catch {
    return false;
  }
}

// ─── Password change (BE-OPB-6, t_b3c518e5; ADR-008 Part B, Part C §6) ──────

/** pm-v1 change-password body, C §6. */
export interface PmV1ChangePasswordBody {
  identifier: string;
  oldAuthProof: string;
  newVerifierSecret: string;
  newAuthProof: string;
  newVaultKeyEncrypted: string;
  newVaultKeyIv: string;
  newVaultKeyTag: string;
}

/**
 * Synthetic change-password body for `account`: the account's current
 * (synthetic) authProof as `oldAuthProof`, random size-exact new values. Like
 * `syntheticAccount`, the server only HMACs the proofs and stores the wrapped
 * vault key opaquely, so random bytes are indistinguishable server-side.
 * Returns the body and the account as it is AFTER a successful change (its
 * authProof is the new one).
 */
export function syntheticChange(
  account: PmV1TestAccount,
  overrides: Partial<Record<keyof PmV1ChangePasswordBody, unknown>> = {},
): { body: PmV1ChangePasswordBody; after: PmV1TestAccount } {
  const body = {
    identifier: account.email,
    oldAuthProof: account.authProof,
    newVerifierSecret: randomB64(32),
    newAuthProof: randomB64(32),
    newVaultKeyEncrypted: randomB64(32),
    newVaultKeyIv: randomB64(12),
    newVaultKeyTag: randomB64(16),
    ...overrides,
  } as PmV1ChangePasswordBody;
  const after: PmV1TestAccount = {
    ...account,
    authProof: body.newAuthProof,
    unlockBody: (identifier = account.email) => ({ identifier, authProof: body.newAuthProof }),
  };
  return { body, after };
}

/**
 * Full client password change (B §1–§3, C §6) through the merged pm-v1 client:
 * prelogin → derive OLD keys (oldAuthProof) → derive NEW keys from the new
 * password with the SAME salt and a NEW random verifierSecret → wrap the vault
 * key under the new vaultKey → ONE POST /auth/change-password.
 *
 * The re-wrap uses the test-only plaintext vault key the account registered
 * with (`wrapVaultKey(newVaultKey, plaintextVaultKey)`); the production client
 * re-wraps without exposing it (FE-OPB-2's `rewrapVaultKey`). Server-side the
 * two are indistinguishable: a 32-byte AES-256-GCM wrap under the new vaultKey.
 *
 * Returns the response and the base64 proofs, so tests can replay them.
 */
export async function clientChangePassword(
  server: FastifyInstance,
  identifier: string,
  oldPassword: string,
  newPassword: string,
  plaintextVaultKey: Uint8Array,
): Promise<{
  res: Awaited<ReturnType<FastifyInstance['inject']>>;
  body: PmV1ChangePasswordBody;
}> {
  const pre = await server.inject({ method: 'POST', url: '/auth/prelogin', payload: { identifier } });
  const { salt: saltB64, verifierSecret: oldSecretB64 } = pre.json() as { salt: string; verifierSecret: string };
  const salt = new Uint8Array(Buffer.from(saltB64, 'base64'));
  const oldKeys = await deriveClientKeys(oldPassword, salt, new Uint8Array(Buffer.from(oldSecretB64, 'base64')));
  const newVerifierSecret = new Uint8Array(randomBytes(32));
  const newKeys = await deriveClientKeys(newPassword, salt, newVerifierSecret);
  const wrapped = await wrapVaultKey(newKeys.vaultKey, plaintextVaultKey);
  const body: PmV1ChangePasswordBody = {
    identifier,
    oldAuthProof: b64(oldKeys.authProof),
    newVerifierSecret: b64(newVerifierSecret),
    newAuthProof: b64(newKeys.authProof),
    newVaultKeyEncrypted: b64(wrapped.vaultKeyEncrypted),
    newVaultKeyIv: b64(wrapped.vaultKeyIv),
    newVaultKeyTag: b64(wrapped.vaultKeyTag),
  };
  oldKeys.authProof.fill(0);
  newKeys.authProof.fill(0);
  const res = await server.inject({ method: 'POST', url: '/auth/change-password', payload: body });
  return { res, body };
}
