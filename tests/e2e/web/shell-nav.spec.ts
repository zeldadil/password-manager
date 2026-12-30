/**
 * Shell primary navigation (t_8654c4d8, criteria 2 and 3).
 *
 * SEC-001 keeps the access token and the vault key in memory only, so a
 * document load ends the session. The sidebar's primary nav must reach every
 * shell screen client-side. This spec unlocks once, walks the five links (each
 * click checked by `ui.openFromNav`: URL, aria-current, h1, no document load),
 * then proves the vault key is still there by decrypting a secret (Reveal) after
 * the walk — Reveal needs the key, the server never sees it.
 */
import { DERIVATION_TIMEOUT_MS, SHELL_NAV, test, expect, type ShellNavLink } from './support/fixtures';
import { syntheticName } from './support/synthetic';

test('primary nav: the five shell links, in order, each a client-side navigation that keeps the session', async ({
  page,
  ui,
  seed,
}) => {
  const session = await seed.seedAccount();
  const resource = await seed.createResource(session, { name: syntheticName('nav') });

  await page.goto('/login');
  await ui.signIn(page, session.account);

  const nav = page.getByRole('navigation', { name: 'Primary' });
  await test.step('the sidebar lists Vault, Folders, Tags, Generator, Settings; Vault is current', async () => {
    await expect(page.getByRole('complementary').getByRole('navigation', { name: 'Primary' })).toBeVisible();
    await expect(nav.getByRole('link')).toHaveText(Object.keys(SHELL_NAV));
    await expect(nav.getByRole('link', { name: 'Vault', exact: true })).toHaveAttribute('aria-current', 'page');
  });

  const requests: string[] = [];
  page.on('request', (r) => {
    if (r.resourceType() === 'document') requests.push(r.url());
  });

  await test.step('each link opens its screen without loading a document', async () => {
    const headings: Record<ShellNavLink, RegExp> = {
      Folders: /^Folders$/,
      Tags: /^Tags$/,
      Generator: /^Generator$/,
      Settings: /^Settings$/,
      Vault: /^Vault$/,
    };
    for (const name of ['Folders', 'Tags', 'Generator', 'Settings', 'Vault'] as const) {
      await ui.openFromNav(page, name);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(headings[name]);
      await expect(nav.locator('[aria-current="page"]')).toHaveText([name]);
    }
    expect(requests, 'a nav click requested a new document').toEqual([]);
  });

  await test.step('unlock, click Tags: the session is still unlocked and the vault key still decrypts', async () => {
    await ui.openFromNav(page, 'Tags');
    await expect(page).not.toHaveURL(/\/(login|unlock)$/);
    await ui.openFromNav(page, 'Vault');
    await page.getByRole('button', { name: `View ${resource.name}`, exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Reveal password' }).click();
    await expect(dialog.locator('code.resource-detail__secret')).toHaveText(resource.password, {
      timeout: DERIVATION_TIMEOUT_MS,
    });
  });
});
