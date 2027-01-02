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

/** The shell's primary navigation, in order: accessible name → route (t_8654c4d8). */
export const SHELL_NAV = {
  Vault: '/vault',
  Folders: '/folders',
  Tags: '/tags',
  Generator: '/generator',
  Settings: '/settings',
} as const;
export type ShellNavLink = keyof typeof SHELL_NAV;

export type ShellRoute =
  | (typeof SHELL_NAV)[ShellNavLink]
  | '/resources/new'
  | '/resources/:id'
  | '/settings/change-password'
  | '/import';

/**
 * The h1 each shell screen renders. A navigation is done when THIS heading is the
 * page's only h1 — not when the URL changed: the router updates the URL first and
 * React commits the new screen later (react-router v7 navigations run in
 * startTransition), so "any visible h1" can still be the previous screen's. That
 * window made a11y-axe measure and grade the Vault page as /resources/new
 * (t_e22bfa99, CI run 52843149535).
 */
export const SHELL_HEADINGS: Record<ShellRoute, string> = {
  '/vault': 'Vault',
  '/folders': 'Folders',
  '/tags': 'Tags',
  '/generator': 'Generator',
  '/settings': 'Settings',
  '/resources/new': 'New resource',
  '/resources/:id': 'Edit resource',
  '/settings/change-password': 'Change master password',
  '/import': 'Import passwords',
};

/** Waits until the screen of `route` is committed: its own h1, and no other h1 left. */
export async function expectShellScreen(page: Page, route: ShellRoute): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: SHELL_HEADINGS[route], exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Marker set on `window` before a navigation; a document load would erase it. */
const NO_RELOAD_MARKER = '__pmNoReloadMarker';

export interface Ui {
  /** Fill and submit the registration form; resolves on the /login "Account created" notice. */
  register(page: Page, account: SyntheticAccount): Promise<void>;
  /** Fill the master-password form on /login or /unlock and wait for the vault. */
  signIn(page: Page, account: Pick<SyntheticAccount, 'email' | 'masterPassword'>): Promise<void>;
  /** Submit the master-password form without waiting for the outcome. */
  submitMasterPassword(page: Page, email: string, masterPassword: string): Promise<void>;
  /**
   * Click a link of the shell's primary navigation (sidebar, t_8654c4d8) and wait
   * for its screen. Fails if the link is missing, if the click loaded a new
   * document (the in-memory session would be gone, SEC-001), or if the link does
   * not become the current page (`aria-current="page"`).
   */
  openFromNav(page: Page, name: ShellNavLink): Promise<void>;
  /**
   * Reach an authenticated screen the way a user does: primary nav link, then the
   * in-page link for sub-screens (`/resources/new` from the vault's "New
   * resource", `/resources/:id` from the vault row, `/settings/change-password`
   * from Settings). `resourceName` is required for `/resources/:id`.
   */
  openShellRoute(page: Page, route: ShellRoute, resourceName?: string): Promise<void>;
  /**
   * Client-side navigation by `history.pushState`, for the pre-auth screens only
   * (`/login`, `/register` after Lock): the unlock screen links to neither. Every
   * authenticated screen is reached through `openFromNav` / `openShellRoute`.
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
    await page.getByRole('checkbox', { name: 'I understand that my master password cannot be recovered' }).check();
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

  async openFromNav(page, name) {
    const path = SHELL_NAV[name];
    const link = page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name, exact: true });
    const marker = await page.evaluate((key) => {
      const value = `${Date.now()}-${Math.random()}`;
      (window as unknown as Record<string, string>)[key] = value;
      return value;
    }, NO_RELOAD_MARKER);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${escapeRegExp(path)}$`));
    await expect(link).toHaveAttribute('aria-current', 'page');
    await expectShellScreen(page, path);
    // Same document: the marker survived, so the in-memory session did too.
    expect(
      await page.evaluate((key) => (window as unknown as Record<string, string>)[key], NO_RELOAD_MARKER),
      `the ${name} link loaded a new document`,
    ).toBe(marker);
  },

  async openShellRoute(page, route, resourceName) {
    switch (route) {
      case '/resources/new':
        await ui.openFromNav(page, 'Vault');
        await page.getByRole('link', { name: 'New resource', exact: true }).click();
        await expect(page).toHaveURL(/\/resources\/new$/);
        break;
      case '/resources/:id':
        if (!resourceName) throw new Error('openShellRoute(/resources/:id) needs the resource name');
        await ui.openFromNav(page, 'Vault');
        await page.getByRole('link', { name: `Open ${resourceName}`, exact: true }).click();
        await expect(page).toHaveURL(/\/resources\/[^/]+$/);
        break;
      case '/settings/change-password':
        await ui.openFromNav(page, 'Settings');
        await page.getByRole('link', { name: 'Change master password', exact: true }).click();
        await expect(page).toHaveURL(/\/settings\/change-password$/);
        break;
      case '/import':
        await ui.openFromNav(page, 'Settings');
        await page.getByRole('link', { name: 'Import passwords from Firefox or Chrome', exact: true }).click();
        await expect(page).toHaveURL(/\/import$/);
        break;
      default: {
        const entry = (Object.entries(SHELL_NAV) as [ShellNavLink, string][]).find(([, p]) => p === route);
        if (!entry) throw new Error(`no shell link for ${route}`);
        await ui.openFromNav(page, entry[0]);
      }
    }
    // The URL alone does not prove the screen was committed (see SHELL_HEADINGS).
    await expectShellScreen(page, route);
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
