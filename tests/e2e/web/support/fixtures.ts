/**
 * Shared Playwright fixtures for the E2E web suite (QA-002a, t_6adb0178).
 * The four QA-002 sibling cards build on these instead of re-creating a harness:
 *
 *   import { test, expect } from './support/fixtures';
 *
 * Fixtures
 *   - `serverClock` — moves the API's clock forward (clock-shim.mjs).
 *   - `seed`        — the seeding client (support/api.ts): synthetic accounts and
 *                     vault content created through the public API.
 *   - `ui`          — page-level helpers for the auth screens and the shell.
 *   - auto: each test starts in a fresh prelogin rate-limit window (below).
 *
 * Evidence (video/trace/screenshot on failure, HTML + JSON report) is configured
 * once in playwright.config.ts and applies to every spec that imports `test`
 * from here or from @playwright/test.
 */

import { test as base, expect, type Page } from '@playwright/test';
import * as seed from './api';
import { E2E_CLOCK_URL } from './env';
import type { SyntheticAccount } from './synthetic';

// ─── Server clock ───────────────────────────────────────────────────────────

export interface ServerClock {
  /** Move the API's clock forward by `ms` (monotonic; never backwards). */
  advance(ms: number): Promise<number>;
  offset(): Promise<number>;
}

const serverClock: ServerClock = {
  async advance(ms) {
    const res = await fetch(`${E2E_CLOCK_URL}/advance?ms=${Math.round(ms)}`, { method: 'POST' });
    if (!res.ok) throw new Error(`server clock advance refused: HTTP ${res.status}`);
    return ((await res.json()) as { offsetMs: number }).offsetMs;
  },
  async offset() {
    const res = await fetch(`${E2E_CLOCK_URL}/offset`);
    if (!res.ok) throw new Error(`server clock read failed: HTTP ${res.status}`);
    return ((await res.json()) as { offsetMs: number }).offsetMs;
  },
};

/** One fixed window of the prelogin limiter (ADR-008 A §6.3: 20 req / 60 s per IP). */
const PRELOGIN_WINDOW_MS = 60_000;

/** Argon2id at the SEC-001 parameters runs in the browser on every unlock/register. */
export const DERIVATION_TIMEOUT_MS = 60_000;

// ─── UI helpers ─────────────────────────────────────────────────────────────

export interface Ui {
  /** Fill and submit the registration form; resolves on the /login "Account created" notice. */
  register(page: Page, account: SyntheticAccount): Promise<void>;
  /** Fill the master-password form on /login or /unlock and wait for the vault. */
  signIn(page: Page, account: Pick<SyntheticAccount, 'email' | 'masterPassword'>): Promise<void>;
  /** Submit the master-password form without waiting for the outcome. */
  submitMasterPassword(page: Page, email: string, masterPassword: string): Promise<void>;
  /**
   * Client-side navigation inside the SPA. A `page.goto` reloads the document and
   * drops the in-memory session (SEC-001: tokens and vault key are never
   * persisted), so authenticated screens must be reached without a reload.
   */
  navigateInApp(page: Page, path: string): Promise<void>;
  /** Locator of the vault table row for a resource name. */
  vaultRow(page: Page, name: string): ReturnType<Page['locator']>;
}

const ui: Ui = {
  async register(page, account) {
    await page.goto('/register');
    await page.getByLabel('Email').fill(account.email);
    await page.getByLabel('Username').fill(account.username);
    await page.getByLabel('Master password', { exact: true }).fill(account.masterPassword);
    await page.getByLabel('Confirm master password').fill(account.masterPassword);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).toHaveURL(/\/login$/, { timeout: DERIVATION_TIMEOUT_MS });
    await expect(page.getByRole('main').getByRole('status')).toHaveText('Account created. Sign in to unlock your vault.');
  },

  async submitMasterPassword(page, email, masterPassword) {
    await page.locator('#email').fill(email);
    await page.locator('#masterPassword').fill(masterPassword);
    await page.locator('form button[type="submit"]').click();
  },

  async signIn(page, account) {
    await ui.submitMasterPassword(page, account.email, account.masterPassword);
    await expect(page).toHaveURL(/\/vault$/, { timeout: DERIVATION_TIMEOUT_MS });
    await expect(page.getByRole('heading', { level: 1, name: 'Vault' })).toBeVisible();
  },

  async navigateInApp(page, path) {
    await page.evaluate((target) => {
      window.history.pushState({}, '', target);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, path);
    await expect(page).toHaveURL(new RegExp(`${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
  },

  vaultRow(page, name) {
    return page.locator('tr.vault-tr').filter({ has: page.getByRole('link', { name: `Open ${name}`, exact: true }) });
  },
};

// ─── test ───────────────────────────────────────────────────────────────────

export const test = base.extend<{
  serverClock: ServerClock;
  seed: typeof seed;
  ui: Ui;
  freshPreloginWindow: void;
}>({
  serverClock: async ({}, use) => {
    await use(serverClock);
  },
  seed: async ({}, use) => {
    await use(seed);
  },
  ui: async ({}, use) => {
    await use(ui);
  },
  // Every browser unlock spends one prelogin request, and all of them come from
  // 127.0.0.1. Moving the server clock past the current fixed window gives each
  // test its own budget of 20, so no test is throttled by the ones before it.
  freshPreloginWindow: [
    async ({}, use) => {
      await serverClock.advance(PRELOGIN_WINDOW_MS + 1_000);
      await use();
    },
    { auto: true },
  ],
});

export { expect };
