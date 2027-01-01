/**
 * Argon2id WASM unavailable (t_3e3fbc0f, found by QA-002b t_ee1e9be0).
 *
 * argon2-browser never rejects when its WebAssembly module cannot be prepared,
 * so register / unlock used to stay on "Deriving your encryption key…" with
 * every field disabled, forever. The fix (apps/web/src/crypto/argon2Readiness.ts
 * + argon2Loader.ts) turns the failure into a generic form error.
 *
 * Two independent ways to make the module unusable, in a real browser:
 *   - "compile refused": the document is served with the SEC-001 policy as
 *     written (`script-src 'self'; object-src 'none'`), which refuses WASM
 *     compilation (`wasm-eval`). This is used ONLY as a fault injector: it says
 *     nothing about which policy ships — that decision belongs to the CSP card
 *     (t_8e08359a / t_c1c9b52e), and any policy without 'wasm-unsafe-eval'
 *     produces the same failure.
 *   - "fetch failed": the `.wasm` request is answered 404 (network fault, bad
 *     deployment), whatever the policy.
 *
 * Expected each time: a generic, non-technical error well before the 30 s guard
 * bound (the loader reports the failure as it happens), the form usable again,
 * and no register / unlock request on the wire.
 */

import type { Page } from '@playwright/test';
import { test, expect } from './support/fixtures';
import { syntheticAccount } from './support/synthetic';

const SEC001_POLICY = "script-src 'self'; object-src 'none'";
const MESSAGE = 'Could not prepare encryption in this browser. Reload the page and try again.';
const DERIVING = 'Deriving your encryption key… This can take a few seconds.';
/** Well under the 30 s guard: the error must come from the reported failure, not the bound. */
const REPORTED_FAILURE_MS = 15_000;

type Fault = 'compile refused' | 'fetch failed';

async function injectFault(page: Page, fault: Fault): Promise<void> {
  if (fault === 'compile refused') {
    await page.route('**/*', async (route) => {
      if (route.request().resourceType() !== 'document') return route.fallback();
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': SEC001_POLICY } });
    });
  } else {
    await page.route('**/*.wasm', (route) => route.fulfill({ status: 404, body: '' }));
  }
}

/** Paths of every POST the page sends. */
function recordPosts(page: Page): string[] {
  const posts: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST') posts.push(new URL(req.url()).pathname);
  });
  return posts;
}

for (const fault of ['compile refused', 'fetch failed'] as const) {
  test.describe(`Argon2id WASM unavailable (${fault})`, () => {
    test('register shows a generic error, re-enables the form and sends nothing', async ({ page }) => {
      await injectFault(page, fault);
      const posts = recordPosts(page);
      const account = syntheticAccount();

      await page.goto('/register');
      await page.getByLabel('Email').fill(account.email);
      await page.getByLabel('Username').fill(account.username);
      await page.getByLabel('Master password', { exact: true }).fill(account.masterPassword);
      await page.getByLabel('Confirm master password').fill(account.masterPassword);
      await page.getByRole('checkbox', { name: 'I understand that my master password cannot be recovered' }).check();
      await page.getByRole('button', { name: 'Create account' }).click();

      await expect(page.getByRole('alert')).toHaveText(MESSAGE, { timeout: REPORTED_FAILURE_MS });
      await expect(page.getByText(DERIVING)).toHaveCount(0);
      for (const label of ['Email', 'Username']) await expect(page.getByLabel(label)).toBeEnabled();
      await expect(page.getByLabel('Master password', { exact: true })).toBeEnabled();
      await expect(page.getByLabel('Confirm master password')).toBeEnabled();
      await expect(page).toHaveURL(/\/register$/);
      expect(posts).not.toContain('/auth/register');
      await expect(page.getByRole('main')).not.toContainText(/wasm|CompileError|argon2/i);
    });

    test('unlock shows a generic error, re-enables the form and never sends /auth/unlock', async ({ page, seed, ui }) => {
      const account = await seed.registerAccount();
      await injectFault(page, fault);
      const posts = recordPosts(page);

      await page.goto('/login');
      await ui.submitMasterPassword(page, account.email, account.masterPassword);

      await expect(page.getByRole('alert')).toHaveText(MESSAGE, { timeout: REPORTED_FAILURE_MS });
      await expect(page.getByText(DERIVING)).toHaveCount(0);
      await expect(page.locator('#email')).toBeEnabled();
      await expect(page.locator('#masterPassword')).toBeEnabled();
      await expect(page).toHaveURL(/\/login$/);
      expect(posts).not.toContain('/auth/unlock');

      // A retry fails at once: the module cannot start before a reload, so not
      // even the prelogin is sent again.
      const before = posts.length;
      await page.locator('#masterPassword').fill(account.masterPassword);
      await page.locator('form button[type="submit"]').click();
      // The form clears the password once the retry has failed.
      await expect(page.locator('#masterPassword')).toHaveValue('', { timeout: REPORTED_FAILURE_MS });
      await expect(page.getByRole('alert')).toHaveText(MESSAGE);
      await expect(page.locator('#masterPassword')).toBeEnabled();
      expect(posts.slice(before)).toEqual([]);
    });
  });
}
