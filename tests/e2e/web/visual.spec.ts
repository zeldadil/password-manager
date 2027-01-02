/**
 * QA-002d (t_0c22d797) — visual regression of the production build.
 *
 * Screens: the vault (dark and light, and at 360 px with the navigation collapsed
 * and open), the forms (login, register, unlock — dark and
 * light —, new and
 * edit resource, change master password, generator, tags), the resource detail
 * modal and its delete confirmation (t_21e1cd4b), the import screen's file step, preview and
 * report (t_810a63ad). Each is compared with `toHaveScreenshot` against a baseline COMMITTED in
 * `visual.spec.ts-snapshots/` (one PNG per screen and engine), never generated on
 * the fly: a missing baseline fails the run.
 *
 * Baselines must come from the CI environment (the Playwright container image pinned in
 * ci.yml and visual-baselines.yml, t_4141f45e); a baseline rendered on another OS or font stack is a false
 * positive waiting to happen. They are regenerated from the CI run's artifact,
 * procedure in tests/e2e/web/README.md ("Visual baselines").
 *
 * Determinism:
 *   - The vault content rendered on screen uses fixed, obviously synthetic display
 *     values (VISUAL_FIXTURE below: reserved `.example.test` TLD, no secret). The
 *     random per-run values of the other specs would change text widths and so the
 *     table layout. The account and every password stay random (support/synthetic.ts)
 *     and are never on screen.
 *   - What still varies per run is masked: timestamps in the detail modal (server
 *     clock), the tag id prefix on the Tags screen, the generator's output and
 *     entropy line (random by design).
 *   - Fixed viewport, locale and timezone; animations disabled and caret hidden by
 *     toHaveScreenshot; web fonts awaited.
 *   - Comparison: per-pixel threshold 0.05 (VISUAL_THRESHOLD) and a 10 px budget
 *     (VISUAL_MAX_DIFF_PIXELS) for Chromium's raster noise, both measured — see there.
 */

import type { Locator, Page } from '@playwright/test';
import { test, expect } from './support/fixtures';
import type { SeedSession } from './support/api';
import { chromeExportCsv } from '../../../apps/web/src/import/browserCsvFixtures';

test.use({
  viewport: { width: 1280, height: 1000 },
  locale: 'en-US',
  timezoneId: 'UTC',
  colorScheme: 'dark',
  // Firefox shares :visited history across browser contexts of one browser, so a
  // link the earlier specs visited (e.g. "Create an account" → /register) rendered
  // in the visited colour in the full run and not in the baseline run (measured on
  // CI run 52781759310: form-login, 383 px). Visited styling is switched off for this
  // file; a different launch option also gives the file its own browser.
  launchOptions: { firefoxUserPrefs: { 'layout.css.visited_links_enabled': false } },
});

/** Fixed display values (AR-4: synthetic, reserved TLD, never a real vault entry). */
const VISUAL_FIXTURE = {
  folder: 'Visual folder',
  tag: 'Visual tag',
  resources: [
    {
      name: 'Visual fixture — Alpha mail',
      username: 'alpha.user@example.test',
      uri: 'https://mail.example.test/login',
      description: 'Synthetic resource for the visual baseline.',
      inFolder: true,
      tagged: true,
    },
    { name: 'Visual fixture — Bravo wiki', username: 'bravo.user@example.test', uri: null, description: null, inFolder: false, tagged: false },
    { name: 'Visual fixture — Charlie repo', username: null, uri: 'https://repo.example.test/', description: null, inFolder: false, tagged: true },
  ],
} as const;

async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

/**
 * Per-pixel colour tolerance (pixelmatch YIQ distance, 0..1). Playwright's default
 * 0.2 is too lax for this palette: measured, moving the dark `--muted-foreground`
 * token from #7d8590 to #4d545c (contrast on #0d1117 ≈5.1:1 → ≈2.5:1, computed)
 * left every screenshot "equal" at 0.2. 0.05 catches that shift, while CI-to-CI rendering noise
 * (measured: ≤ 2 pixels with a channel delta ≤ 3 between two baseline renders) stays
 * far below it.
 */
const VISUAL_THRESHOLD = 0.05;

/**
 * Pixel budget per screenshot. Chromium's raster is not bit-stable between CI runs:
 * measured over four CI renders of the same commit, 1–2 isolated pixels differ on
 * some screens (CI run 52785539528: 1 px on form-change-password, form-generator,
 * form-resource-edit). The smallest real change measured by the source mutations is
 * 367 px (muted token, form-change-password); a one-glyph text change is tens of
 * pixels. 10 px absorbs the noise and nothing of that size.
 */
const VISUAL_MAX_DIFF_PIXELS = 10;

async function snap(page: Page, name: string, mask: Locator[] = []): Promise<void> {
  await settle(page);
  // Soft: one run reports every screen that differs, not only the first one.
  await expect.soft(page).toHaveScreenshot(`${name}.png`, {
    mask,
    animations: 'disabled',
    caret: 'hide',
    threshold: VISUAL_THRESHOLD,
    maxDiffPixels: VISUAL_MAX_DIFF_PIXELS,
  });
}

async function seedVisualVault(seed: typeof import('./support/api')): Promise<{ session: SeedSession; firstId: string }> {
  const session = await seed.seedAccount();
  const folder = await seed.createFolder(session, { name: VISUAL_FIXTURE.folder });
  const tag = await seed.createTag(session, { name: VISUAL_FIXTURE.tag });
  let firstId = '';
  for (const r of VISUAL_FIXTURE.resources) {
    const created = await seed.createResource(session, {
      name: r.name,
      username: r.username,
      uri: r.uri,
      description: r.description,
      folderId: r.inFolder ? folder.id : null,
      tagIds: r.tagged ? [tag.id] : [],
    });
    firstId ||= created.id;
  }
  return { session, firstId };
}

test.describe('visual regression — committed baselines', () => {
  test('pre-auth forms: login, register, unlock', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await snap(page, 'form-login');

    await page.goto('/register');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await snap(page, 'form-register');

    await page.goto('/unlock');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await snap(page, 'form-unlock');
  });

  test('vault, detail modal and the authenticated forms', async ({ page, ui, seed }) => {
    test.setTimeout(180_000);
    const { session, firstId } = await seedVisualVault(seed);
    const first = VISUAL_FIXTURE.resources[0];
    await page.goto('/login');
    await ui.signIn(page, session.account);
    await expect(page.locator('.vault-count')).toHaveText('3 resources');
    // The API lists by name (case-insensitive), then id (t_86bf8a0d): Alpha, Bravo, Charlie.
    await expect(page.locator('tr.vault-tr')).toHaveText(VISUAL_FIXTURE.resources.map((r) => new RegExp(`^${r.name}`)));
    await expect(ui.vaultRow(page, first.name).locator('td[data-th="Folder"]')).toHaveText(VISUAL_FIXTURE.folder);
    await snap(page, 'vault-dark');

    await page.getByRole('button', { name: `View ${first.name}`, exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: first.name })).toBeVisible();
    await expect(dialog.getByText('Password hidden')).toBeAttached();
    await snap(page, 'modal-resource-detail', [dialog.locator('dd:has(time)')]);
    // t_21e1cd4b: the delete confirmation over the detail window (cancelled).
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    const confirm = page.getByRole('alertdialog', { name: `Delete “${first.name}”?` });
    await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await snap(page, 'modal-resource-delete');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);

    await ui.openShellRoute(page, '/resources/new');
    await expect(page.getByRole('heading', { level: 1, name: 'New resource' })).toBeVisible();
    await snap(page, 'form-resource-new');

    await ui.openShellRoute(page, '/resources/:id', first.name);
    await expect(page).toHaveURL(new RegExp(`/resources/${firstId}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Edit resource' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(first.name);
    await snap(page, 'form-resource-edit', [page.locator('input[type="password"]')]);

    await ui.openShellRoute(page, '/settings/change-password');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await snap(page, 'form-change-password');

    await ui.openFromNav(page, 'Generator');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await snap(page, 'form-generator', [page.locator('.generator-output'), page.getByTestId('generator-entropy')]);

    await ui.openFromNav(page, 'Tags');
    await expect(page.getByRole('heading', { level: 1, name: 'Tags' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Tags' }).getByText(VISUAL_FIXTURE.tag, { exact: true })).toBeVisible();
    await snap(page, 'form-tags', [page.locator('.tags-card__id')]);

    await ui.openFromNav(page, 'Vault');
    // The shell at 360 px (redesign 4/4, t_f64ea39f): sidebar collapsed, then
    // open (it takes a row under the header and pushes the list down).
    await page.setViewportSize({ width: 360, height: 800 });
    await expect(page.locator('.vault-count')).toHaveText('3 resources');
    await expect(page.locator('#app-sidebar')).toBeHidden();
    await snap(page, 'vault-narrow');
    await page.getByRole('button', { name: 'Navigation menu' }).click();
    await expect(page.locator('#app-sidebar')).toBeVisible();
    // The first entry takes focus on open. Opened with the pointer here, so no
    // focus ring is drawn (:focus-visible); the keyboard path is in
    // shell-responsive.spec.ts.
    await expect(page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Vault' })).toBeFocused();
    await snap(page, 'vault-narrow-nav-open');
    await page.keyboard.press('Escape');
    await expect(page.locator('#app-sidebar')).toBeHidden();
    await page.setViewportSize({ width: 1280, height: 1000 });

    await page.getByRole('button', { name: 'Switch to light mode' }).click();
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
    await expect(page.locator('.vault-count')).toHaveText('3 resources');
    await snap(page, 'vault-light');

    // The pre-auth screens in the light theme (redesign 3/4, t_c712af2c). The
    // theme is in-memory state that outlives the shell, so after Lock /unlock,
    // then /login and /register reached in-app, render light (no reload).
    await page.getByRole('button', { name: 'Lock vault' }).click();
    await expect(page).toHaveURL(/\/unlock$/);
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await snap(page, 'form-unlock-light');
    for (const path of ['/login', '/register']) {
      await ui.navigateInApp(page, path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
      await snap(page, `form-${path.slice(1)}-light`);
    }
  });

  test('import: file step, preview and report (t_810a63ad)', async ({ page, ui, seed }) => {
    test.setTimeout(120_000);
    const session = await seed.seedAccount();
    await seed.createFolder(session, { name: VISUAL_FIXTURE.folder });
    await seed.createResource(session, {
      name: 'Visual fixture — Existing mail',
      username: 'alpha.user@example.test',
      uri: 'https://mail.example.test/login',
    });
    // Fixed display values; the passwords are random and never on screen.
    const csv = chromeExportCsv([
      { name: 'Visual import — Delta shop', url: 'https://shop.example.test/account', username: 'delta.user@example.test', note: 'synthetic note' },
      { name: 'Visual import — Echo forum', url: 'https://forum.example.test/', username: 'echo.user@example.test' },
      { name: 'Visual import — Alpha mail', url: 'https://mail.example.test/inbox', username: 'alpha.user@example.test' },
      { name: 'Visual import — Foxtrot', url: 'https://foxtrot.example.test', username: 'foxtrot.user@example.test', password: '' },
    ]);
    await page.goto('/login');
    await ui.signIn(page, session.account);
    await ui.openShellRoute(page, '/import');
    await expect(page.getByLabel('CSV file exported from Firefox or Chrome')).toBeVisible();
    await snap(page, 'import-file');

    await page
      .getByLabel('CSV file exported from Firefox or Chrome')
      .setInputFiles({ name: 'passwords.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
    await expect(page.getByRole('heading', { name: '2. Check and confirm' })).toBeVisible();
    await expect(page.getByLabel('Destination folder').locator('option')).toHaveCount(2);
    await snap(page, 'import-preview');

    await page.getByRole('button', { name: 'Import 2 entries' }).click();
    await expect(page.getByRole('heading', { name: 'Import finished' })).toBeVisible();
    await page.getByRole('heading', { name: 'Import finished' }).blur();
    await snap(page, 'import-report');
  });
});
