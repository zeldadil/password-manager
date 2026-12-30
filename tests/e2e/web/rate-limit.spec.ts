/**
 * E2E-WEB critical path 4 (QA-002a, t_6adb0178):
 *   wrong master password ×5 → lockout (client countdown + server lockout)
 *   → cooldown elapses → unlock with the right password succeeds.
 *
 * ADR-008 A §6.1: 5 consecutive failures lock the account for 15 minutes, and
 * the server answers the same 401 for "wrong password" and "locked out". The Web
 * UI mirrors the threshold and shows a countdown (MasterPasswordForm.tsx).
 *
 * The 15-minute cooldown is not slept through: the browser clock is driven by
 * `page.clock` and the API clock by the `serverClock` fixture (test-only shim,
 * tests/e2e/web/support/clock-shim.mjs). Both are moved by the same amount.
 *
 * The test also proves the lockout is enforced by the SERVER, not only by the
 * form: during the cooldown, the correct password sent straight to the API is
 * refused with 401.
 */

import { test, expect, DERIVATION_TIMEOUT_MS } from './support/fixtures';
import { syntheticWrongMasterPassword } from './support/synthetic';

const MAX_FAILED_ATTEMPTS = 5; // ADR-008 A §6.1
const LOCKOUT_MS = 15 * 60 * 1000; // ADR-008 A §6.1

test('wrong password → lockout → unlock after the cooldown', async ({ page, ui, seed, serverClock }) => {
  test.slow(); // six in-browser Argon2id derivations

  const account = await seed.registerAccount();

  await page.clock.install();
  await page.goto('/login');

  await test.step(`${MAX_FAILED_ATTEMPTS - 1} wrong passwords: generic error, form still usable`, async () => {
    for (let i = 1; i < MAX_FAILED_ATTEMPTS; i++) {
      await ui.submitMasterPassword(page, account.email, syntheticWrongMasterPassword());
      await expect(page.locator('#login-error')).toHaveText('Invalid email or master password.', {
        timeout: DERIVATION_TIMEOUT_MS,
      });
      // The typed password is dropped after a failure.
      await expect(page.locator('#masterPassword')).toHaveValue('');
      await expect(page.locator('#masterPassword')).toBeEnabled();
    }
  });

  await test.step('5th wrong password: locked out, countdown shown, form disabled', async () => {
    await ui.submitMasterPassword(page, account.email, syntheticWrongMasterPassword());
    await expect(page.locator('#login-error')).toHaveText('Too many failed attempts. Please try again later.', {
      timeout: DERIVATION_TIMEOUT_MS,
    });
    await expect(page.locator('#login-rate-limit-countdown')).toHaveText(/^Try again in 1[45]:\d\d$/);
    await expect(page.locator('#masterPassword')).toBeDisabled();
    await expect(page.locator('#email')).toBeDisabled();
    await expect(page.locator('form button[type="submit"]')).toBeDisabled();
  });

  await test.step('the server enforces the lockout: the right password is refused during the cooldown', async () => {
    await expect(seed.unlockAccount(account)).rejects.toMatchObject({ status: 401 });
  });

  await test.step('after the cooldown the form re-enables and the right password unlocks', async () => {
    await serverClock.advance(LOCKOUT_MS + 5_000);
    await page.clock.fastForward(LOCKOUT_MS + 5_000);
    await expect(page.locator('#login-rate-limit-countdown')).toHaveCount(0);
    await expect(page.locator('#login-error')).toHaveCount(0);
    await expect(page.locator('#masterPassword')).toBeEnabled();

    await ui.signIn(page, account);
  });
});
