/**
 * Synthetic data for the E2E web suite (QA-002a, t_6adb0178) — AR-4,
 * TEST_STRATEGY §7.
 *
 * Every value is generated per call: a random run-unique suffix, reserved TLDs
 * only (`.example.test`), and secrets from the shared factories in
 * tests/fixtures/crypto.ts (`randomBytes`, never a dictionary word, never a
 * memorized string). Nothing here is hard-coded data and nothing is read from a
 * file, so no value can come from a real vault.
 *
 * The unique suffix keeps tests independent on the single shared E2E database:
 * no two tests ever see the same account, resource, folder or tag name.
 */

import { randomBytes } from 'node:crypto';
import { syntheticMasterPassword, syntheticSecret } from '../../../fixtures/crypto';

/** Short random hex suffix (run-unique, not a secret). */
export function uniqueSuffix(bytes = 4): string {
  return randomBytes(bytes).toString('hex');
}

export interface SyntheticAccount {
  email: string;
  username: string;
  /** ~144-bit random master password (tests/fixtures/crypto.ts). Memory only. */
  masterPassword: string;
}

export function syntheticAccount(): SyntheticAccount {
  const id = uniqueSuffix();
  const mp = syntheticMasterPassword();
  return {
    email: `e2e-user-${id}@example.test`,
    username: `e2e-user-${id}`,
    masterPassword: mp,
  };
}

/** A wrong master password guaranteed to differ from any generated one. */
export function syntheticWrongMasterPassword(): string {
  return `wrong-${syntheticMasterPassword()}`;
}

/** Resource secret, `test-secret-<random>` (tests/fixtures/crypto.ts). */
export function syntheticSecretPassword(): string {
  return syntheticSecret();
}

/** Display name with a label the spec can read, plus a unique suffix: `e2e-<label>-<hex>`. */
export function syntheticName(label: string): string {
  return `e2e-${label}-${uniqueSuffix(3)}`;
}

/** Login URI on a reserved TLD. */
export function syntheticUri(): string {
  return `https://app-${uniqueSuffix(3)}.example.test/login`;
}

/** Resource username on a reserved TLD. */
export function syntheticLogin(): string {
  return `login-${uniqueSuffix(3)}@example.test`;
}
