/**
 * E2E-WEB critical path 1 (QA-002a, t_6adb0178):
 *   register → unlock → vault (list + search on API-seeded data)
 *   → view secret (Reveal, FE-003d) → lock → unlock → view secret again.
 *
 * Register and every unlock go through the UI (pm-v1 derivation in the browser).
 * The resources are seeded through the API with the ADR-010 encryption done on
 * the test side (architect decision on the card), so the Reveal step proves the
 * browser decrypts a real ADR-010 ciphertext under the vault key it unwrapped.
 * Create/edit through the resource form is out of scope here (t_30981437, after
 * FE-003e).
 */

import { test, expect } from './support/fixtures';
import { syntheticAccount, syntheticLogin, syntheticName, syntheticUri, uniqueSuffix } from './support/synthetic';

test('register → unlock → search → reveal → lock → unlock → reveal', async ({ page, ui, seed, browserName }) => {
  // NEGATIVE CONTROL (t_c3b98d8e) — DO NOT MERGE: a silent per-engine skip must fail web-webkit (M4).
  test.skip(browserName === 'webkit');
  const account = syntheticAccount();

  await test.step('register through the UI', async () => {
    await ui.register(page, account);
  });

  // Two resources share a search term, one does not; all names are run-unique.
  const term = `grp${uniqueSuffix(3)}`;
  const resources = await test.step('seed three resources through the API (ADR-010)', async () => {
    const session = await seed.unlockRegisteredAccount(account);
    const a = await seed.createResource(session, {
      name: syntheticName(`${term}-a`),
      username: syntheticLogin(),
      uri: syntheticUri(),
    });
    const b = await seed.createResource(session, { name: syntheticName(`${term}-b`), username: syntheticLogin() });
    const other = await seed.createResource(session, { name: syntheticName('other'), uri: syntheticUri() });
    return { a, b, other };
  });

  await test.step('unlock through the UI lands on the vault with the seeded data', async () => {
    await ui.signIn(page, account);
    await expect(page.locator('.vault-count')).toHaveText('3 resources');
    for (const r of Object.values(resources)) {
      await expect(ui.vaultRow(page, r.name)).toBeVisible();
    }
    await expect(ui.vaultRow(page, resources.a.name).locator('td[data-th="Username"]')).toHaveText(
      resources.a.username ?? '',
    );
  });

  await test.step('search narrows the list to the matching resources', async () => {
    await page.getByRole('searchbox', { name: 'Search' }).fill(term);
    await expect(page.locator('.vault-count')).toHaveText(`2 resources matching “${term}”`);
    await expect(ui.vaultRow(page, resources.a.name)).toBeVisible();
    await expect(ui.vaultRow(page, resources.b.name)).toBeVisible();
    await expect(ui.vaultRow(page, resources.other.name)).toHaveCount(0);

    await page.getByRole('searchbox', { name: 'Search' }).fill(`nomatch${uniqueSuffix(3)}`);
    await expect(page.locator('.vault-empty')).toContainText('No resources match');

    await page.getByRole('button', { name: 'Clear search' }).click();
    await expect(page.locator('.vault-count')).toHaveText('3 resources');
  });

  const dialog = page.getByRole('dialog');

  await test.step('view secret: Reveal decrypts the ADR-010 ciphertext, Hide masks it again', async () => {
    await page.getByRole('button', { name: `View ${resources.a.name}`, exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: resources.a.name })).toBeVisible();
    await expect(dialog.getByText('Password hidden')).toBeAttached();

    await dialog.getByRole('button', { name: 'Reveal password' }).click();
    await expect(dialog.locator('code.resource-detail__secret')).toHaveText(resources.a.password);

    await dialog.getByRole('button', { name: 'Hide password' }).click();
    await expect(dialog.locator('code.resource-detail__secret')).toHaveCount(0);
    await expect(page.getByText(resources.a.password)).toHaveCount(0);
  });

  await test.step('lock drops the session: /unlock, no vault content, no secret in the DOM', async () => {
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole('button', { name: 'Lock vault' }).click();
    await expect(page).toHaveURL(/\/unlock$/);
    await expect(page.getByText('Vault locked — enter master password to unlock')).toBeVisible();
    await expect(page.locator('tr.vault-tr')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(resources.a.password);
  });

  await test.step('unlock again restores the vault and the vault key', async () => {
    await ui.signIn(page, account);
    await expect(page.locator('.vault-count')).toHaveText('3 resources');
    await page.getByRole('button', { name: `View ${resources.b.name}`, exact: true }).click();
    await dialog.getByRole('button', { name: 'Reveal password' }).click();
    await expect(dialog.locator('code.resource-detail__secret')).toHaveText(resources.b.password);
  });
});
