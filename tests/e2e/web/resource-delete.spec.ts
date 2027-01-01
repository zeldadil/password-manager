/**
 * E2E-WEB: delete a vault entry (t_21e1cd4b).
 *
 *   1. create (form) → detail → Delete → Escape cancels (nothing deleted, checked
 *      through the API) → Delete → confirm → gone from the list, the count and the
 *      search, announced, one DELETE on the wire, the API answers 404
 *   2. edit form → Delete → Cancel (nothing deleted) → Delete → confirm → back on
 *      /vault with the announcement, gone from the list and the search
 *   3. an entry deleted elsewhere (second client) → the confirmation shows the
 *      404 and stays open; Cancel → the detail window is still there, nothing lost
 *
 * No reload anywhere: a reload would drop the in-memory session (SEC-001), so each
 * step also proves the list updated in place.
 *
 * Data: synthetic per run (support/synthetic.ts).
 */

import type { Page, Request } from '@playwright/test';
import { test, expect } from './support/fixtures';
import {
  syntheticAccount,
  syntheticLogin,
  syntheticName,
  syntheticSecretPassword,
  syntheticUri,
  uniqueSuffix,
} from './support/synthetic';

/** DELETE requests to the resources API seen by the page. */
function recordDeletes(page: Page): Request[] {
  const seen: Request[] = [];
  page.on('request', (req) => {
    if (req.method() === 'DELETE' && /\/api\/v1\/resources\//.test(new URL(req.url()).pathname)) seen.push(req);
  });
  return seen;
}

async function resourceIdOf(page: Page, name: string): Promise<string> {
  const href = await page.getByRole('link', { name: `Open ${name}`, exact: true }).getAttribute('href');
  const match = /^\/resources\/([0-9a-f-]{36})$/.exec(href ?? '');
  expect(match, `vault link for ${name} should point at /resources/<uuid>, got ${href}`).not.toBeNull();
  return (match as RegExpExecArray)[1];
}

/** The "Delete “name”?" confirmation. */
function confirmation(page: Page, name: string) {
  return page.getByRole('alertdialog', { name: `Delete “${name}”?` });
}

test('create → delete from the detail window: Escape cancels, confirm removes it from the list and the search', async ({
  page,
  ui,
  seed,
}) => {
  const account = syntheticAccount();
  const term = `del${uniqueSuffix(3)}`;
  const created = { name: syntheticName(`${term}-a`), username: syntheticLogin(), pw: syntheticSecretPassword() };

  await ui.register(page, account);
  const api = await seed.unlockRegisteredAccount(account);
  const sibling = await seed.createResource(api, { name: syntheticName(`${term}-b`), uri: syntheticUri() });
  await ui.signIn(page, account);
  await expect(page.locator('.vault-count')).toHaveText('1 resource');
  const deletes = recordDeletes(page);

  let id = '';
  await test.step('create an entry through the form', async () => {
    await page.getByRole('link', { name: 'New resource', exact: true }).click();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill(created.name);
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill(created.username);
    await page.getByRole('textbox', { name: 'Password', exact: true }).fill(created.pw);
    await page.getByRole('button', { name: 'Create resource' }).click();
    await expect(page).toHaveURL(/\/vault$/);
    await expect(page.locator('.vault-count')).toHaveText('2 resources');
    id = await resourceIdOf(page, created.name);
  });

  const detail = page.locator('[role="dialog"].resource-detail');

  await test.step('Delete asks for confirmation, naming the entry; Escape cancels', async () => {
    await page.getByRole('button', { name: `View ${created.name}`, exact: true }).click();
    await expect(detail.getByRole('heading', { name: created.name })).toBeVisible();
    await detail.getByRole('button', { name: 'Delete', exact: true }).click();
    const confirm = confirmation(page, created.name);
    await expect(confirm).toBeVisible();
    await expect(confirm).toHaveAccessibleDescription(new RegExp(`The entry “${created.name}” and its password`));
    await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
    // Focus stays inside: Tab → Delete, Tab → Cancel.
    await page.keyboard.press('Tab');
    await expect(confirm.getByRole('button', { name: 'Delete', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    // Only the confirmation closed; the detail window is still open.
    await expect(detail.getByRole('heading', { name: created.name })).toBeVisible();
    await expect(detail.getByRole('button', { name: 'Delete', exact: true })).toBeFocused();
    expect(deletes).toHaveLength(0);
    expect((await seed.readResource(api, id)).status).toBe(200);
  });

  await test.step('confirm: one DELETE, the row leaves the list, the count drops, announced', async () => {
    await detail.getByRole('button', { name: 'Delete', exact: true }).click();
    await confirmation(page, created.name).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(detail).toHaveCount(0);
    await expect(page.locator('.vault-status')).toHaveText(`“${created.name}” was deleted.`);
    await expect(page.getByRole('heading', { level: 1, name: 'Vault' })).toBeFocused();
    await expect(ui.vaultRow(page, created.name)).toHaveCount(0);
    await expect(page.locator('.vault-count')).toHaveText('1 resource');
    await expect(ui.vaultRow(page, sibling.name)).toBeVisible();
    expect(deletes.map((r) => new URL(r.url()).pathname)).toEqual([`/api/v1/resources/${id}`]);
    expect((await seed.readResource(api, id)).status).toBe(404);
  });

  await test.step('the search no longer finds it', async () => {
    await page.getByRole('searchbox', { name: 'Search' }).fill(term);
    await expect(page.locator('.vault-count')).toHaveText(`1 resource matching “${term}”`);
    await expect(ui.vaultRow(page, created.name)).toHaveCount(0);
    await expect(ui.vaultRow(page, sibling.name)).toBeVisible();
    await page.getByRole('searchbox', { name: 'Search' }).fill(created.name);
    await expect(page.locator('.vault-count')).toHaveText(`0 resources matching “${created.name}”`);
    await expect(page.locator('.vault-empty')).toHaveText(`No resources match “${created.name}”.`);
  });
});

test('delete from the edit form: Cancel deletes nothing; confirm returns to the vault without it', async ({
  page,
  ui,
  seed,
}) => {
  const session = await seed.seedAccount();
  const term = `edl${uniqueSuffix(3)}`;
  const target = await seed.createResource(session, { name: syntheticName(`${term}-a`), username: syntheticLogin() });
  const keep = await seed.createResource(session, { name: syntheticName(`${term}-b`), username: syntheticLogin() });
  await page.goto('/login');
  await ui.signIn(page, session.account);
  await expect(page.locator('.vault-count')).toHaveText('2 resources');
  const deletes = recordDeletes(page);

  await ui.openShellRoute(page, '/resources/:id', target.name);
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(target.name);

  await test.step('Cancel: nothing deleted, still on the form', async () => {
    const del = page.getByRole('button', { name: 'Delete', exact: true });
    await del.click();
    await confirmation(page, target.name).getByRole('button', { name: 'Cancel' }).click();
    await expect(confirmation(page, target.name)).toHaveCount(0);
    await expect(del).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`/resources/${target.id}$`));
    expect(deletes).toHaveLength(0);
    expect((await seed.readResource(session, target.id)).status).toBe(200);
  });

  await test.step('confirm: back on /vault, announced, gone from the list and the search', async () => {
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await confirmation(page, target.name).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page).toHaveURL(/\/vault$/);
    await expect(page.locator('.vault-status')).toHaveText(`“${target.name}” was deleted.`);
    await expect(page.locator('.vault-count')).toHaveText('1 resource');
    await expect(ui.vaultRow(page, target.name)).toHaveCount(0);
    await expect(ui.vaultRow(page, keep.name)).toBeVisible();
    await page.getByRole('searchbox', { name: 'Search' }).fill(term);
    await expect(page.locator('.vault-count')).toHaveText(`1 resource matching “${term}”`);
    await expect(ui.vaultRow(page, target.name)).toHaveCount(0);
    expect(deletes).toHaveLength(1);
    expect((await seed.readResource(session, target.id)).status).toBe(404);
  });
});

test('an entry deleted elsewhere: the 404 is shown in the confirmation, nothing on screen is lost', async ({
  page,
  ui,
  seed,
}) => {
  const session = await seed.seedAccount();
  const target = await seed.createResource(session, { name: syntheticName('gone'), username: syntheticLogin() });
  await page.goto('/login');
  await ui.signIn(page, session.account);
  await expect(ui.vaultRow(page, target.name)).toBeVisible();

  const detail = page.locator('[role="dialog"].resource-detail');
  await page.getByRole('button', { name: `View ${target.name}`, exact: true }).click();
  await detail.getByRole('button', { name: 'Reveal password' }).click();
  await expect(detail.locator('code.resource-detail__secret')).toHaveText(target.password);

  // Deleted by another client while the window is open.
  expect(await seed.deleteResource(session, target.id)).toBe(200);

  await detail.getByRole('button', { name: 'Delete', exact: true }).click();
  const confirm = confirmation(page, target.name);
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(confirm.getByRole('alert')).toHaveText(`“${target.name}” no longer exists. It may have been deleted elsewhere.`);
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toHaveCount(0);
  // The window and what it showed are intact.
  await expect(detail.locator('code.resource-detail__secret')).toHaveText(target.password);
});
