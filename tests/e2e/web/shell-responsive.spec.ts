/**
 * FE redesign 4/4 (t_f64ea39f), criterion 2 — the shell at 360 px.
 *
 * Below 768 px the sidebar collapses behind the header's "Navigation menu"
 * toggle (apps/web/src/components/layout: AppShell + layout.css). This spec
 * checks, in a real engine, what jsdom cannot: the page does not scroll
 * sideways at 360 px, the collapsed sidebar is out of sight and out of the
 * accessibility tree, the toggle opens and closes it from the keyboard, a
 * navigation from it stays client-side (SEC-001: the session lives in memory,
 * a document load would end it) and collapses it, and axe finds nothing at
 * this width, navigation open and closed.
 *
 * axe runs through the same builder as a11y-axe.spec.ts (default rule set +
 * target-size), but at a fixed 360 px viewport: `gradeRoute` there resizes to
 * 1280 px by design. The viewport is tall enough that no scroll container clips
 * the seeded content (a clipped node comes back "incomplete").
 */
import type { Page } from '@playwright/test';
import { test, expect, expectShellScreen } from './support/fixtures';
import { axeBuilder, formatFindings, waitForSettledPage } from './support/axe';
import { syntheticLogin, syntheticName, syntheticUri } from './support/synthetic';

const WIDTH = 360;

test.use({ viewport: { width: WIDTH, height: 1200 } });

const MARKER = '__pmNarrowNoReload';

async function setMarker(page: Page): Promise<string> {
  return page.evaluate((key) => {
    const value = `${Date.now()}-${Math.random()}`;
    (window as unknown as Record<string, string>)[key] = value;
    return value;
  }, MARKER);
}

async function readMarker(page: Page): Promise<string | undefined> {
  return page.evaluate((key) => (window as unknown as Record<string, string>)[key], MARKER);
}

async function expectAxeClean(page: Page, where: string, include?: string): Promise<void> {
  // Same settle rule as a11y-axe.spec.ts: nothing loading, no running animation
  // or transition, layout unchanged for 10 frames (support/axe.ts). Waiting on
  // each `animation.finished` instead rejects when a transition is cancelled
  // (AbortError, seen on CI WebKit).
  await waitForSettledPage(page);
  const builder = axeBuilder(page);
  if (include) builder.include(include);
  const results = await builder.analyze();
  expect(results.violations, `axe violations at ${WIDTH}px (${where}):\n${formatFindings(results.violations)}`).toEqual([]);
  expect(results.incomplete, `axe incomplete at ${WIDTH}px (${where}):\n${formatFindings(results.incomplete)}`).toEqual([]);
  expect(results.passes.length, `axe graded nothing at ${where}`).toBeGreaterThan(include ? 5 : 20);
}

test('360 px: collapsible sidebar, keyboard operable, client-side navigation, axe clean', async ({ page, ui, seed }) => {
  test.setTimeout(120_000);
  const session = await seed.seedAccount();
  const resource = await seed.createResource(session, {
    name: syntheticName('narrow'),
    username: syntheticLogin(),
    uri: syntheticUri(),
  });

  await page.goto('/login');
  await ui.signIn(page, session.account);

  const toggle = page.getByRole('button', { name: 'Navigation menu' });
  const sidebar = page.locator('#app-sidebar');
  const primary = page.getByRole('navigation', { name: 'Primary' });

  await test.step('collapsed: the sidebar is out of sight and of the a11y tree; the page never scrolls sideways', async () => {
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(sidebar).toBeHidden();
    await expect(page.getByRole('complementary')).toHaveCount(0);
    await expect(page.getByRole('banner').getByRole('searchbox', { name: 'Search' })).toBeVisible();
    await expect(ui.vaultRow(page, resource.name)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(WIDTH);
    await expectAxeClean(page, '/vault, navigation collapsed');
  });

  await test.step('keyboard: Enter opens it and focus moves to the first entry; Escape closes it back to the toggle', async () => {
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(sidebar).toBeVisible();
    await expect(primary.getByRole('link', { name: 'Vault', exact: true })).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(WIDTH);
    await expectAxeClean(page, '/vault, navigation open');

    await page.keyboard.press('Escape');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(sidebar).toBeHidden();
    await expect(toggle).toBeFocused();
  });

  await test.step('a navigation from it stays in the document and collapses it', async () => {
    const marker = await setMarker(page);
    await page.keyboard.press('Enter');
    await expect(primary.getByRole('link', { name: 'Vault', exact: true })).toBeFocused();
    await page.keyboard.press('Tab'); // Folders
    await page.keyboard.press('Tab'); // Tags
    await expect(primary.getByRole('link', { name: 'Tags', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/tags$/);
    await expectShellScreen(page, '/tags');
    await expect(sidebar).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(await readMarker(page), 'the Tags link loaded a new document').toBe(marker);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(WIDTH);
  });

  await test.step('back on the vault (pointer this time), the detail modal opens and fits', async () => {
    const marker = await setMarker(page);
    await toggle.click();
    await primary.getByRole('link', { name: 'Vault', exact: true }).click();
    await expect(page).toHaveURL(/\/vault$/);
    await expectShellScreen(page, '/vault');
    await expect(sidebar).toBeHidden();
    expect(await readMarker(page), 'the Vault link loaded a new document').toBe(marker);
    await page.getByRole('button', { name: `View ${resource.name}`, exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: resource.name })).toBeVisible();
    const box = await dialog.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= WIDTH, `dialog box ${JSON.stringify(box)}`).toBe(true);
    // Scoped to the dialog: clicking View scrolled the table sideways, so the
    // columns behind the overlay are partly clipped by the table's own scroll
    // box — axe answers "partially obscured" for those, not a finding.
    await expectAxeClean(page, '/vault, detail modal', '[role="dialog"]');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  });
});
