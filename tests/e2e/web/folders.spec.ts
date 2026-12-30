/**
 * E2E-WEB critical path 2 (QA-002a, t_6adb0178):
 *   folder create → move a resource into it → the folder's permission mask is
 *   applied to the resource (ADR-003 §3.4/§3.5, BE-003g).
 *
 * Scope on master (recorded on the card): the Web UI has no folder screen wired
 * to data yet — FoldersPage is a placeholder, and AppShell renders the sidebar
 * FolderTree without folders — and no UI moves a resource. Folder creation and
 * the move therefore go through the public API (the same calls a folder UI will
 * make), and the UI part checks what the vault list shows. When the folder UI
 * lands, the API steps here are the ones to replace by UI steps.
 *
 * "Mask applied" is observable from the grantee's side: before the move the
 * grantee cannot see the resource (404); after it, they can read it (200) but
 * not change it (403), because the mask grants `read`.
 */

import { test, expect } from './support/fixtures';
import { syntheticLogin, syntheticName } from './support/synthetic';

test('folder create → move resource in → permission mask applied', async ({ page, ui, seed }) => {
  const owner = await seed.seedAccount();
  const grantee = await seed.seedAccount();

  const folder = await test.step('owner creates a folder with a read mask for the grantee (API)', async () => {
    const created = await seed.createFolder(owner, {
      name: syntheticName('folder'),
      permissionMask: { level: 'read', granteeType: 'user', granteeId: grantee.account.id },
    });
    expect(created.permissionMask).toEqual({ level: 'read', granteeType: 'user', granteeId: grantee.account.id });
    return created;
  });

  const resource = await seed.createResource(owner, { name: syntheticName('in-folder'), username: syntheticLogin() });

  await test.step('before the move the grantee has no access', async () => {
    expect((await seed.readResource(grantee, resource.id)).status).toBe(404);
    expect(resource.permissionIds).toHaveLength(0);
  });

  await test.step('owner moves the resource into the folder (API)', async () => {
    const moved = await seed.updateResource(owner, resource.id, { folderId: folder.id });
    expect(moved.folderId).toBe(folder.id);
    expect(moved.permissionIds).toHaveLength(1);
  });

  await test.step('mask applied: the grantee can read the resource but not update it', async () => {
    const read = await seed.readResource(grantee, resource.id);
    expect(read.status).toBe(200);
    expect(read.resource?.name).toBe(resource.name);
    expect(await seed.patchResourceStatus(grantee, resource.id, { name: syntheticName('renamed') })).toBe(403);
  });

  await test.step('the owner still sees the moved resource in the vault (UI)', async () => {
    await page.goto('/login');
    await ui.signIn(page, owner.account);
    await expect(ui.vaultRow(page, resource.name)).toBeVisible();
  });
});

test('the vault list shows the folder of a moved resource', async ({ page, ui, seed }) => {
  // KNOWN DEFECT (see the QA-002a card): VaultPage reads `folderName` from each
  // row, but GET /api/v1/resources returns `folderId` only, so the Folder column
  // is always "—". test.fail() keeps the suite green while the defect is open and
  // turns red as soon as it is fixed, so the annotation cannot be forgotten.
  test.fail(true, 'VaultPage expects folderName; the API returns folderId only');

  const owner = await seed.seedAccount();
  const folder = await seed.createFolder(owner, { name: syntheticName('folder') });
  const resource = await seed.createResource(owner, { name: syntheticName('in-folder'), folderId: folder.id });

  await page.goto('/login');
  await ui.signIn(page, owner.account);
  await expect(ui.vaultRow(page, resource.name).locator('td[data-th="Folder"]')).toHaveText(folder.name);
});
