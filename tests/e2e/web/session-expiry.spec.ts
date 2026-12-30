/**
 * E2E-WEB critical path 5 (QA-002a, t_6adb0178):
 *   session expiry → auto-lock → unlock restores the vault.
 *
 * Behaviour on master (SessionProvider.tsx, useSessionRequest.ts, refresh.ts):
 *   - the access token lives 15 min (ACCESS_TOKEN_TTL_SEC); a request made with an
 *     expired token gets 401, and the UI tries ONE refresh (extend());
 *   - the API refuses the refresh when the session has been idle longer than
 *     AUTO_LOCK_TIMEOUT_MS (default 15 min) — "Session expired due to inactivity";
 *   - a refused refresh ends the session (expire()): tokens and vault key dropped,
 *     redirect to /login.
 *   - unlocking again reloads the vault from the server: same resources, and the
 *     new vault key decrypts them.
 * The 16 minutes of inactivity are simulated by moving the browser clock
 * (page.clock) and the API clock (serverClock fixture) by the same amount.
 */

import { test, expect } from './support/fixtures';
import { syntheticName, syntheticUri } from './support/synthetic';

const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000; // apps/services/api/src/auth/unlock.ts
const AUTO_LOCK_TIMEOUT_MS = 15 * 60 * 1000; // apps/services/api/src/config.ts default
const IDLE_MS = Math.max(ACCESS_TOKEN_TTL_MS, AUTO_LOCK_TIMEOUT_MS) + 60_000;

test('idle past the auto-lock timeout → next request ends the session → unlock restores the vault', async ({
  page,
  ui,
  seed,
  serverClock,
}) => {
  const session = await seed.seedAccount();
  const first = await seed.createResource(session, { name: syntheticName('idle-a'), uri: syntheticUri() });
  const second = await seed.createResource(session, { name: syntheticName('idle-b') });

  await page.clock.install();
  await page.goto('/login');

  await test.step('unlock: the vault shows the seeded resources', async () => {
    await ui.signIn(page, session.account);
    await expect(page.locator('.vault-count')).toHaveText('2 resources');
  });

  await test.step(`${IDLE_MS / 60_000} min idle, then a request: refresh refused, session ended`, async () => {
    await serverClock.advance(IDLE_MS);
    await page.clock.fastForward(IDLE_MS);

    const refresh = page.waitForResponse((r) => r.url().endsWith('/auth/refresh'));
    await page.getByRole('button', { name: 'Refresh resource list' }).click();
    expect((await refresh).status()).toBe(401);

    await expect(page).toHaveURL(/\/login$/);
    await expect(page.locator('tr.vault-tr')).toHaveCount(0);
  });

  await test.step('the old access token is dead server-side too', async () => {
    await expect(seed.listResources(session)).rejects.toMatchObject({ status: 401 });
  });

  await test.step('unlock again restores the vault and the vault key', async () => {
    await ui.signIn(page, session.account);
    await expect(page.locator('.vault-count')).toHaveText('2 resources');
    await expect(ui.vaultRow(page, first.name)).toBeVisible();
    await expect(ui.vaultRow(page, second.name)).toBeVisible();

    const dialog = page.getByRole('dialog');
    await page.getByRole('button', { name: `View ${first.name}`, exact: true }).click();
    await dialog.getByRole('button', { name: 'Reveal password' }).click();
    await expect(dialog.locator('code.resource-detail__secret')).toHaveText(first.password);
  });
});

test('the auto-lock warning banner appears in the last minute of the session', async ({ page, ui, seed }) => {
  // KNOWN DEFECT (see the QA-002a card): AutoLockBanner decides its visibility in
  // an effect that only re-runs when `expiresAt` changes — there is no timer — so
  // in a real session the banner never appears as the expiry approaches (it can
  // only show if the session was already within 60 s when the shell mounted).
  // The same page.clock mechanism drives the lockout countdown in
  // rate-limit.spec.ts, which passes, so the clock is not the cause.
  // test.fail() flips red once the defect is fixed.
  test.fail(true, 'AutoLockBanner never re-evaluates visibility as time passes');

  const session = await seed.seedAccount();

  await page.clock.install();
  await page.goto('/login');
  await ui.signIn(page, session.account);

  // 45 s before the access token expires: inside the 60 s warning window
  // (AutoLockBanner.tsx, FE-002c AC2).
  await page.clock.fastForward(ACCESS_TOKEN_TTL_MS - 45_000);
  await expect(page.locator('.auto-lock-banner')).toBeVisible();
  await expect(page.locator('.auto-lock-banner__message')).toContainText('Your session will lock in');
});
