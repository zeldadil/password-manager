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
import type * as SeedApi from './support/api';
import type { SeedSession } from './support/api';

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

/*
 * "Move…" a folder (t_76129850, decision t_60cc8404): a destination dialog —
 * not a drag — reachable from the sidebar folder menu and the Folders screen,
 * operable with the keyboard alone and with single clicks (WCAG 2.1.1, 2.5.7).
 * The folder itself and its descendants are never offered as a destination.
 *
 * Tree used by both tests (sibling order in the dialog is by name, hence the
 * a-/b- prefixes):
 *   a-parent ── child ── grandchild
 *   b-other
 */
async function seedMoveTree(seed: typeof SeedApi, owner: SeedSession) {
  const parent = await seed.createFolder(owner, { name: syntheticName('a-parent') });
  const child = await seed.createFolder(owner, { name: syntheticName('child'), parentId: parent.id });
  const grandchild = await seed.createFolder(owner, { name: syntheticName('grandchild'), parentId: child.id });
  const other = await seed.createFolder(owner, { name: syntheticName('b-other') });
  return { parent, child, grandchild, other };
}

async function parentOf(seed: typeof SeedApi, owner: SeedSession, id: string): Promise<string | null> {
  return (await seed.listFolders(owner)).find((f) => f.id === id)?.parentId ?? null;
}

test('Move… from the sidebar, keyboard only: descendants excluded, arrows + Enter, focus back on the folder', async ({ page, ui, seed }) => {
  test.setTimeout(120_000);
  const owner = await seed.seedAccount();
  const { parent, child, grandchild, other } = await seedMoveTree(seed, owner);

  await page.goto('/login');
  await ui.signIn(page, owner.account);
  const tree = sidebarTree(page);
  const parentItem = tree.getByRole('treeitem', { name: parent.name, exact: true });
  await expect(parentItem).toBeVisible();

  await test.step('Shift+F10 on the folder, then Move… with the arrows and Enter', async () => {
    await parentItem.focus();
    await page.keyboard.press('Shift+F10');
    const menu = page.getByRole('menu', { name: `Actions for ${parent.name}` });
    await expect(menu).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: 'Move…' })).toBeFocused();
    await page.keyboard.press('Enter');
  });

  const dialog = page.getByRole('dialog', { name: `Move folder “${parent.name}”` });
  await test.step('the dialog offers the vault root (current) and the other branch only', async () => {
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    const radios = dialog.getByRole('radio');
    await expect(radios).toHaveCount(2);
    await expect(dialog.getByRole('radio', { name: 'Vault root (current location)' })).toBeChecked();
    await expect(dialog.getByRole('radio', { name: 'Vault root (current location)' })).toBeFocused();
    await expect(dialog.getByRole('radio', { name: other.name, exact: true })).toBeVisible();
    for (const excluded of [parent.name, child.name, grandchild.name]) {
      await expect(dialog.getByText(excluded, { exact: true })).toHaveCount(0);
    }
    await expect(dialog.getByRole('button', { name: 'Move', exact: true })).toBeDisabled();
  });

  await test.step('negative control: Escape cancels, nothing moves, focus returns to the folder', async () => {
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(parentItem).toBeFocused();
    expect(await parentOf(seed, owner, parent.id)).toBeNull();
  });

  await test.step('ArrowDown chooses the other folder, Enter moves; the API and the tree follow', async () => {
    await page.keyboard.press('Shift+F10');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect(dialog.getByRole('radio', { name: other.name, exact: true })).toBeChecked();
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => parentOf(seed, owner, parent.id)).toBe(other.id);
    const moved = tree.getByRole('treeitem', { name: parent.name, exact: true });
    await expect(moved).toHaveAttribute('aria-level', '2');
    await expect(tree.getByRole('treeitem', { name: other.name, exact: true })).toHaveAttribute('aria-expanded', 'true');
    await expect(moved).toBeFocused();
  });
});

test('Move… on the Folders screen with single clicks: the folder lands under the chosen parent', async ({ page, ui, seed }) => {
  test.setTimeout(120_000);
  const owner = await seed.seedAccount();
  const { parent, child, grandchild, other } = await seedMoveTree(seed, owner);

  await page.goto('/login');
  await ui.signIn(page, owner.account);
  await ui.openFromNav(page, 'Folders');
  await expect(folderList(page).getByText(`${parent.name} / ${child.name} / ${grandchild.name}`, { exact: true })).toBeVisible();

  await test.step('the parent cannot be moved under its own child or grandchild', async () => {
    await folderList(page).getByRole('button', { name: `Move folder ${parent.name}`, exact: true }).click();
    const dialog = page.getByRole('dialog', { name: `Move folder “${parent.name}”` });
    await expect(dialog.getByRole('radio')).toHaveCount(2);
    await expect(dialog.getByText(child.name, { exact: true })).toHaveCount(0);
    await expect(dialog.getByText(grandchild.name, { exact: true })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(folderList(page).getByRole('button', { name: `Move folder ${parent.name}`, exact: true })).toBeFocused();
  });

  await test.step('one click on the destination, one click on Move (no drag)', async () => {
    await folderList(page).getByRole('button', { name: `Move folder ${grandchild.name}`, exact: true }).click();
    const dialog = page.getByRole('dialog', { name: `Move folder “${grandchild.name}”` });
    await expect(dialog.getByRole('radio', { name: `${parent.name} / ${child.name} (current location)`, exact: true })).toBeChecked();
    await dialog.getByText(other.name, { exact: true }).click();
    await expect(dialog.getByRole('radio', { name: other.name, exact: true })).toBeChecked();
    await dialog.getByRole('button', { name: 'Move', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  });

  await test.step('the server, the list and the sidebar show the new place', async () => {
    await expect.poll(() => parentOf(seed, owner, grandchild.id)).toBe(other.id);
    await expect(folderList(page).getByText(`${other.name} / ${grandchild.name}`, { exact: true })).toBeVisible();
  });
});
