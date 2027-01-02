/**
 * QA-002d (t_0c22d797) — browser-level accessibility of the production build.
 *
 * The FE-001k sweep (apps/web/src/a11y/routes.a11y.test.tsx) grades every route in
 * jsdom and has to disable `color-contrast` (WCAG 1.4.3) and `target-size`
 * (WCAG 2.5.8): no rendering, no geometry. This spec grades the same routes in
 * Chromium, Firefox and WebKit, against `vite build` served by `vite preview`
 * (playwright.config.ts → webServer), with axe's full default rule set plus
 * `target-size` (support/axe.ts explains why it has to be switched on).
 *
 * Per route (and per state: theme, open modal, open disclosure) the harness:
 *   1. grows the viewport until no scroll container clips content,
 *   2. runs axe and requires violations == [] AND incomplete == [], with
 *      color-contrast and target-size each grading ≥ 1 node,
 *   3. checks every rule axe enables by default actually ran (no silent disable),
 *   4. applies two deliberate mutations through the same builder — the app's text
 *      token pushed near the background (must fail color-contrast) and two adjacent
 *      12 px buttons (must fail target-size) — so a check that always passes would
 *      turn this spec red,
 *   5. logs one `A11Y …` line with the counters and attaches the JSON records.
 *
 * Route list: the cases below are tied to apps/web/src/routes.tsx in both
 * directions (`route coverage`), as FE-001k does, so a route added to the table is
 * graded here or fails this spec.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect } from './support/fixtures';
import { attachRecords, gradeRoute, type RouteRecord } from './support/axe';
import { syntheticLogin, syntheticName, syntheticUri } from './support/synthetic';

// Specs are transpiled to CommonJS by Playwright (the repo root is not "type": "module").
const ROUTES_TSX = path.resolve(__dirname, '../../../apps/web/src/routes.tsx');

/** Pre-auth cases: requested path → where the router lands (guards included). */
const PRE_AUTH = [
  { path: '/login', resolved: '/login' },
  { path: '/register', resolved: '/register' },
  { path: '/unlock', resolved: '/unlock' },
  { path: '/', resolved: '/login' },
  { path: '/no/such/route', resolved: '/login', splatWitness: true },
] as const;

/** Authenticated screens (inside AppShell). `:id` is filled with a seeded resource. */
const SHELL = [
  '/vault',
  '/resources/new',
  '/resources/:id',
  '/folders',
  '/tags',
  '/settings',
  '/settings/change-password',
  '/generator',
  '/import',
] as const;

function declaredPaths(): string[] {
  const source = readFileSync(ROUTES_TSX, 'utf8');
  return [...source.matchAll(/\bpath:\s*'([^']+)'/g)].map((m) => m[1]);
}

test.describe('route coverage — the browser sweep is tied to the route table', () => {
  test('every declared path is graded, and nothing undeclared is', () => {
    const declared = declaredPaths();
    expect(declared.length, 'no path parsed from routes.tsx').toBeGreaterThan(5);
    const swept = new Set<string>([...PRE_AUTH.map((r) => r.path), ...SHELL]);
    const concrete = declared.filter((p) => p !== '*');
    const unswept = concrete.filter((p) => !swept.has(p));
    expect(unswept, `routes.tsx declares paths this spec does not grade: ${unswept.join(', ')}`).toEqual([]);
    if (declared.includes('*')) {
      expect(PRE_AUTH.some((r) => 'splatWitness' in r), 'catch-all route has no witness case').toBe(true);
    }
    const undeclared = [...swept].filter(
      (p) => !concrete.includes(p) && !PRE_AUTH.some((r) => r.path === p && 'splatWitness' in r),
    );
    expect(undeclared, `graded paths routes.tsx does not declare: ${undeclared.join(', ')}`).toEqual([]);
  });
});

test.describe('axe-core in the browser — full default rule set + target-size', () => {
  test('pre-auth routes and guards (dark theme)', async ({ page }, info) => {
    // 5 states × 3 axe runs; 8–14 s on CI, over 30 s on a loaded host.
    test.setTimeout(120_000);
    const records: RouteRecord[] = [];
    try {
      for (const { path, resolved } of PRE_AUTH) {
        await page.goto(path);
        await expect(page).toHaveURL(new RegExp(`${resolved}$`));
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await gradeRoute(page, info, { route: path, theme: 'dark' }, records);
      }
    } finally {
      await attachRecords(info, records);
    }
  });

  test('authenticated routes, open modal and open disclosure (dark theme)', async ({ page, ui, seed }, info) => {
    test.setTimeout(180_000);
    const records: RouteRecord[] = [];
    const session = await seed.seedAccount();
    const folder = await seed.createFolder(session, { name: syntheticName('folder') });
    const tag = await seed.createTag(session, { name: syntheticName('tag') });
    const resource = await seed.createResource(session, {
      name: syntheticName('a11y'),
      username: syntheticLogin(),
      uri: syntheticUri(),
      folderId: folder.id,
      tagIds: [tag.id],
      description: 'Synthetic description for the accessibility sweep.',
    });
    const spare = await seed.createResource(session, { name: syntheticName('a11y-b'), username: syntheticLogin() });

    try {
      await page.goto('/login');
      await ui.signIn(page, session.account);
      expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');

      for (const pattern of SHELL) {
        await ui.openShellRoute(page, pattern, resource.name);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        if (pattern === '/vault') await expect(ui.vaultRow(page, resource.name)).toBeVisible();
        if (pattern === '/resources/:id') await expect(page.locator('input').first()).toBeVisible();
        await gradeRoute(page, info, { route: pattern, theme: 'dark' }, records);
      }

      await ui.openFromNav(page, 'Vault');
      await page.getByRole('button', { name: `View ${resource.name}`, exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Reveal password' }).click();
      await expect(dialog.locator('code.resource-detail__secret')).toHaveText(resource.password);
      await gradeRoute(page, info, { route: '/vault', theme: 'dark', state: 'detail modal, password revealed' }, records);
      // t_21e1cd4b: the delete confirmation over the detail window.
      await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
      const confirm = page.getByRole('alertdialog');
      await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await gradeRoute(page, info, { route: '/vault', theme: 'dark', state: 'delete confirmation' }, records);
      await confirm.getByRole('button', { name: 'Cancel' }).click();
      await expect(confirm).toHaveCount(0);
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(dialog).toHaveCount(0);

      await page.getByRole('button', { name: 'Account' }).click();
      await expect(page.getByRole('banner').getByRole('link', { name: 'Settings' })).toBeVisible();
      await gradeRoute(page, info, { route: '/vault', theme: 'dark', state: 'account disclosure open' }, records);
      await page.keyboard.press('Escape');

      // t_21e1cd4b: the vault after a delete, with its status message.
      await page.getByRole('button', { name: `View ${spare.name}`, exact: true }).click();
      await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(page.locator('.vault-status')).toHaveText(`“${spare.name}” was deleted.`);
      await gradeRoute(page, info, { route: '/vault', theme: 'dark', state: 'after a delete, status shown' }, records);
    } finally {
      await attachRecords(info, records);
    }
  });

  test('light theme: authenticated routes, modal, then the pre-auth screens after Lock', async ({ page, ui, seed }, info) => {
    test.setTimeout(180_000);
    const records: RouteRecord[] = [];
    const session = await seed.seedAccount();
    const resource = await seed.createResource(session, {
      name: syntheticName('a11y-light'),
      username: syntheticLogin(),
      uri: syntheticUri(),
    });
    const isLight = async () => expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');

    try {
      await page.goto('/login');
      await ui.signIn(page, session.account);
      await page.getByRole('button', { name: 'Switch to light mode' }).click();
      await isLight();

      for (const pattern of SHELL) {
        await ui.openShellRoute(page, pattern, resource.name);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await isLight();
        await gradeRoute(page, info, { route: pattern, theme: 'light' }, records);
      }

      await ui.openFromNav(page, 'Vault');
      await page.getByRole('button', { name: `View ${resource.name}`, exact: true }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await gradeRoute(page, info, { route: '/vault', theme: 'light', state: 'detail modal' }, records);
      await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' })).toBeFocused();
      await gradeRoute(page, info, { route: '/vault', theme: 'light', state: 'delete confirmation' }, records);
      await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();

      // The theme is in-memory state that outlives the shell: after Lock the
      // pre-auth screens render in the theme the user chose (no reload).
      await page.getByRole('button', { name: 'Lock vault' }).click();
      await expect(page).toHaveURL(/\/unlock$/);
      await isLight();
      await gradeRoute(page, info, { route: '/unlock', theme: 'light', state: 'after Lock' }, records);
      for (const path of ['/login', '/register']) {
        await ui.navigateInApp(page, path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await isLight();
        await gradeRoute(page, info, { route: path, theme: 'light', state: 'after Lock' }, records);
      }
    } finally {
      await attachRecords(info, records);
    }
  });
});
