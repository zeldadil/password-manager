/**
 * E2E-WEB critical path 2 (QA-002a t_6adb0178; through the UI since t_37fc5ece):
 *   folder create → move a resource into it → the folder's permission mask is
 *   applied to the resource (ADR-003 §3.4/§3.5, BE-003g).
 *
 * The folder is created on the Folders screen and the resource is moved from
 * its edit form (Folder select → PATCH folderId), as a user does. Two steps stay
 * on the API, on purpose:
 *   - seeding the accounts and the resource (not what this path tests);
 *   - setting the folder's permission mask: the Web UI has no mask / sharing
 *     editor (sharing is post-MVP, PROJECT_BRIEF §1), so the mask is put on the
 *     UI-created folder through PATCH /folders/:id before the move.
 *
 * "Mask applied" is observable from the grantee's side: before the move the
 * grantee cannot see the resource (404); after it, they can read it (200) but
 * not change it (403), because the mask grants `read`.
 */

import type { Page } from '@playwright/test';
import { test, expect, type Ui } from './support/fixtures';
import { syntheticLogin, syntheticName } from './support/synthetic';

/** The Folders screen's list (not the sidebar tree). */
const folderList = (page: Page) => page.getByRole('main').getByRole('list', { name: 'Your folders' });
/** The sidebar FolderTree. */
const sidebarTree = (page: Page) => page.getByRole('complementary').getByRole('tree', { name: 'Folders' });

async function createFolderInUi(page: Page, name: string): Promise<void> {
  await page.getByLabel('Folder name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Create folder', exact: true }).click();
  await expect(folderList(page).getByText(name, { exact: true })).toBeVisible();
}

async function moveResourceInUi(page: Page, ui: Ui, resourceName: string, folderName: string) {
  await ui.openShellRoute(page, '/resources/:id', resourceName);
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(resourceName);
  const select = page.getByLabel('Folder', { exact: true });
  await expect(select.locator('option', { hasText: folderName })).toHaveCount(1);
  await select.selectOption({ label: folderName });
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page).toHaveURL(/\/vault$/);
}

test('folder create → move resource in → permission mask applied (UI)', async ({ page, ui, seed }) => {
  test.setTimeout(120_000);
  const owner = await seed.seedAccount();
  const grantee = await seed.seedAccount();
  const resource = await seed.createResource(owner, { name: syntheticName('in-folder'), username: syntheticLogin() });
  const folderName = syntheticName('folder');

  await test.step('owner signs in and opens Folders from the sidebar', async () => {
    await page.goto('/login');
    await ui.signIn(page, owner.account);
    await ui.openFromNav(page, 'Folders');
    await expect(page.getByRole('heading', { level: 1, name: 'Folders' })).toBeVisible();
  });

  await test.step('negative control: a blank name is refused and creates nothing', async () => {
    await page.getByLabel('Folder name', { exact: true }).fill('   ');
    await page.getByRole('button', { name: 'Create folder', exact: true }).click();
    await expect(page.getByText('Enter a folder name.', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Folder name', { exact: true })).toHaveAttribute('aria-invalid', 'true');
    expect(await seed.listFolders(owner)).toEqual([]);
  });

  const folder = await test.step('owner creates the folder in the UI; the sidebar tree shows it', async () => {
    await createFolderInUi(page, folderName);
    await expect(sidebarTree(page).getByText(folderName, { exact: true })).toBeVisible();
    const folders = await seed.listFolders(owner);
    expect(folders.map((f) => f.name)).toEqual([folderName]);
    return folders[0];
  });

  await test.step('the folder gets a read mask for the grantee (API: no mask editor in the UI)', async () => {
    const masked = await seed.setFolderPermissionMask(owner, folder.id, {
      level: 'read',
      granteeType: 'user',
      granteeId: grantee.account.id,
    });
    expect(masked.permissionMask).toEqual({ level: 'read', granteeType: 'user', granteeId: grantee.account.id });
  });

  await test.step('before the move the grantee has no access', async () => {
    expect((await seed.readResource(grantee, resource.id)).status).toBe(404);
    expect(resource.permissionIds).toHaveLength(0);
  });

  await test.step('owner moves the resource into the folder from its edit form (UI)', async () => {
    await moveResourceInUi(page, ui, resource.name, folderName);
    await expect(ui.vaultRow(page, resource.name).locator('td[data-th="Folder"]')).toHaveText(folderName);
  });

  await test.step('the move reached the server, and the mask was applied', async () => {
    await expect
      .poll(async () => (await seed.listResources(owner)).find((r) => r.id === resource.id)?.folderId)
      .toBe(folder.id);
    const moved = (await seed.listResources(owner)).find((r) => r.id === resource.id);
    expect(moved?.permissionIds).toHaveLength(1);
    const read = await seed.readResource(grantee, resource.id);
    expect(read.status).toBe(200);
    expect(read.resource?.name).toBe(resource.name);
    expect(await seed.patchResourceStatus(grantee, resource.id, { name: syntheticName('renamed') })).toBe(403);
  });
});

test('rename and delete a folder in the UI; the vault list follows', async ({ page, ui, seed }) => {
  test.setTimeout(120_000);
  const owner = await seed.seedAccount();
  const folder = await seed.createFolder(owner, { name: syntheticName('folder') });
  const resource = await seed.createResource(owner, { name: syntheticName('in-folder'), folderId: folder.id });
  const renamed = syntheticName('renamed');

  await page.goto('/login');
  await ui.signIn(page, owner.account);
  await ui.openFromNav(page, 'Folders');

  await test.step('rename: PATCH { name }; the list, the sidebar and the vault show the new name', async () => {
    await folderList(page).getByRole('button', { name: `Rename folder ${folder.name}`, exact: true }).click();
    const input = page.getByLabel(`New name for ${folder.name}`, { exact: true });
    await input.fill(renamed);
    await page.getByRole('button', { name: 'Save name', exact: true }).click();
    await expect(folderList(page).getByText(renamed, { exact: true })).toBeVisible();
    await expect(sidebarTree(page).getByText(renamed, { exact: true })).toBeVisible();
    expect((await seed.listFolders(owner)).map((f) => f.name)).toEqual([renamed]);
    await ui.openFromNav(page, 'Vault');
    await expect(ui.vaultRow(page, resource.name).locator('td[data-th="Folder"]')).toHaveText(renamed);
    await ui.openFromNav(page, 'Folders');
  });

  await test.step('negative control: dismissing the delete confirmation keeps the folder', async () => {
    page.once('dialog', (dialog) => void dialog.dismiss());
    await folderList(page).getByRole('button', { name: `Delete folder ${renamed}`, exact: true }).click();
    await expect(folderList(page).getByText(renamed, { exact: true })).toBeVisible();
    expect((await seed.listFolders(owner)).map((f) => f.name)).toEqual([renamed]);
  });

  await test.step('delete after confirmation: the folder is gone, its resource is back at the root', async () => {
    page.once('dialog', (dialog) => void dialog.accept());
    await folderList(page).getByRole('button', { name: `Delete folder ${renamed}`, exact: true }).click();
    await expect(page.getByText('No folders yet. Create one above.', { exact: true })).toBeVisible();
    await expect(sidebarTree(page)).toHaveCount(0);
    expect(await seed.listFolders(owner)).toEqual([]);
    expect((await seed.listResources(owner)).find((r) => r.id === resource.id)?.folderId).toBeNull();
    await ui.openFromNav(page, 'Vault');
    await expect(ui.vaultRow(page, resource.name).locator('td[data-th="Folder"]')).toHaveText('—');
  });
});

test('the vault list shows the folder of a moved resource', async ({ page, ui, seed }) => {
  // Regression guard for t_af3091c3: GET /api/v1/resources returns `folderId`
  // only, and the vault list resolves it to the folder's name via GET /folders.
  const owner = await seed.seedAccount();
  const folder = await seed.createFolder(owner, { name: syntheticName('folder') });
  const resource = await seed.createResource(owner, { name: syntheticName('in-folder'), folderId: folder.id });

  await page.goto('/login');
  await ui.signIn(page, owner.account);
  await expect(ui.vaultRow(page, resource.name).locator('td[data-th="Folder"]')).toHaveText(folder.name);
});
