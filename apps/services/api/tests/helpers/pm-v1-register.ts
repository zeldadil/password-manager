/** @fileoverview Test fixtures for the pm-v1 `POST /auth/register` body
 * (ADR-008 A §2.1, BE-OPB-3 t_d3d7ac3d). Synthetic data only (AR-4).
 *
 * Two builders:
 *
 *  - `syntheticRegisterBody()` — random bytes of the exact A §2.1 sizes. Enough
 *    for every registration test: the server treats all of these fields as
 *    opaque bytes (it never derives, never unwraps).
 *
 *  - `legacyUnlockCompatRegisterBody()` — TRANSITIONAL, removed by BE-OPB-5
 *    (t_ee73a91a). Until BE-OPB-5 lands, `POST /auth/unlock` is still the
 *    legacy master-password route: the server re-derives a key from the
 *    password and decrypts `vaultKeyEncrypted` with it. Suites that need a
 *    working unlock (tokens for folders/resources/tags, lock, refresh, …)
 *    therefore register a body whose wrapped vault key is the legacy record
 *    produced by the EXISTING `registerMasterPassword()` (packages/crypto,
 *    unchanged). This is not a pm-v1 construction and not new crypto: it only
 *    moves the call that the old route made server-side into the test, so the
 *    legacy unlock keeps working against a pm-v1 registration. `authProof` is
 *    random; BE-OPB-5 replaces this helper with a real client derivation.
 */

import { randomBytes } from 'node:crypto';
import { KDF_PARAMS, registerMasterPassword } from '@password-manager/crypto';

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

const b64 = (n: number) => randomBytes(n).toString('base64');

/** Random, size-exact pm-v1 registration body (A §2.1). */
export function syntheticRegisterBody(
  identity: { email: string; username: string },
  overrides: Partial<Record<keyof PmV1RegisterBody, unknown>> = {},
): PmV1RegisterBody {
  return {
    email: identity.email,
    username: identity.username,
    salt: b64(16),
    kdfParams: { ...KDF_PARAMS },
    verifierSecret: b64(32),
    authProof: b64(32),
    vaultKeyEncrypted: b64(32),
    vaultKeyIv: b64(12),
    vaultKeyTag: b64(16),
    ...overrides,
  } as PmV1RegisterBody;
}

/** TRANSITIONAL (until BE-OPB-5, t_ee73a91a): pm-v1 body whose wrapped vault
 * key lets the still-legacy `POST /auth/unlock` succeed with `masterPassword`. */
export async function legacyUnlockCompatRegisterBody(input: {
  masterPassword: string;
  email: string;
  username: string;
}): Promise<PmV1RegisterBody> {
  const record = await registerMasterPassword(Buffer.from(input.masterPassword, 'utf-8'));
  return syntheticRegisterBody(
    { email: input.email, username: input.username },
    {
      salt: record.salt.toString('base64'),
      vaultKeyEncrypted: record.vaultKeyEncrypted.toString('base64'),
      vaultKeyIv: record.vaultKeyIv.toString('base64'),
      vaultKeyTag: record.vaultKeyTag.toString('base64'),
    },
  );
}
