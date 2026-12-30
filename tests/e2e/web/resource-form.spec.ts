/**
 * E2E-WEB create/edit journeys through the resource form (QA-002a.2, t_30981437,
 * after FE-003e / t_59303b60). Built on the QA-002a harness (t_6adb0178).
 *
 *   1. register → unlock → create resource (form) → search → edit → lock → unlock
 *      → view secret
 *   2. create: an empty password is refused before any request, with a message on
 *      the field
 *   3. generator → create resource with the generated password
 *
 * Every secret the form stores is checked twice:
 *   - in the browser, by Reveal after a fresh unlock (the Web UI decrypts with the
 *     vault key it unwrapped, ADR-010);
 *   - independently of the browser, by reading the record back through the API
 *     and decrypting it on the test side (`seed.readResourceSecret`, ADR-010 with
 *     AAD = resource id). This proves what the form actually stored — not only
 *     what the UI shows — including that an edit without a new password keeps
 *     the stored secret and that an edit with one replaces it.
 *
 * The generator journey runs through the panel embedded in the form ("Generate
 * password" → "Fill form"). The standalone /generator screen renders the panel
 * without `onFill` (its "Fill form" stays disabled by design, FE-003f) and no
 * link leads from it to the form; that is asserted below so a change there is
 * noticed.
 *
 * Data: synthetic per run (support/synthetic.ts, tests/fixtures/crypto.ts).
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

/** `/resources/<uuid>` → `<uuid>`, read from the vault row's "Open <name>" link. */
async function resourceIdOf(page: Page, name: string): Promise<string> {
  const href = await page.getByRole('link', { name: `Open ${name}`, exact: true }).getAttribute('href');
  const match = /^\/resources\/([0-9a-f-]{36})$/.exec(href ?? '');
  expect(match, `vault link for ${name} should point at /resources/<uuid>, got ${href}`).not.toBeNull();
  return (match as RegExpExecArray)[1];
}

/** Concatenated Web Storage of the page (the form must never persist a secret, SEC-001). */
async function webStorageDump(page: Page): Promise<string> {
  return page.evaluate(() => {
    const dump = (s: Storage) => Array.from({ length: s.length }, (_, i) => `${s.key(i)}=${s.getItem(s.key(i) ?? '')}`);
    return [...dump(window.localStorage), ...dump(window.sessionStorage)].join('\n');
  });
}

/** Write requests (POST/PATCH/PUT) to the resources API seen by the page. */
function recordResourceWrites(page: Page): Request[] {
  const writes: Request[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'GET' && /\/api\/v1\/resources(\/|$|\?)/.test(new URL(req.url()).pathname)) {
      writes.push(req);
    }
  });
  return writes;
}

async function revealIn(page: Page, name: string): Promise<ReturnType<Page['locator']>> {
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: `View ${name}`, exact: true }).click();
  await expect(dialog.getByRole('heading', { name })).toBeVisible();
  await dialog.getByRole('button', { name: 'Reveal password' }).click();
  return dialog.locator('code.resource-detail__secret');
}

async function closeDialog(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

test('register → unlock → create (form) → search → edit → lock → unlock → view secret', async ({
  page,
  ui,
  seed,
}) => {
  const account = syntheticAccount();
  const term = `frm${uniqueSuffix(3)}`;
  const created = {
    name: syntheticName(`${term}-new`),
    username: syntheticLogin(),
    uri: syntheticUri(),
    description: `e2e description ${uniqueSuffix(3)}`,
    pw: syntheticSecretPassword(),
  };
  const renamed = syntheticName(`${term}-renamed`);
  const renamedLogin = syntheticLogin();
  const replacementPw = syntheticSecretPassword();

  await test.step('register through the UI', async () => {
    await ui.register(page, account);
  });

  // An API session on the same account: seeds one unrelated resource (so the
  // search has something to exclude) and later reads back what the form stored.
  const api = await seed.unlockRegisteredAccount(account);
  const other = await seed.createResource(api, { name: syntheticName('other'), uri: syntheticUri() });

  await test.step('unlock through the UI', async () => {
    await ui.signIn(page, account);
    await expect(page.locator('.vault-count')).toHaveText('1 resource');
  });

  const writes = recordResourceWrites(page);
  let id = '';

  await test.step('create a resource through the form', async () => {
    await page.getByRole('link', { name: 'New resource', exact: true }).click();
    await expect(page).toHaveURL(/\/resources\/new$/);
    await expect(page.getByRole('heading', { level: 1, name: 'New resource' })).toBeVisible();

    await page.getByRole('textbox', { name: 'Name', exact: true }).fill(created.name);
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill(created.username);
    await page.getByRole('textbox', { name: 'URI', exact: true }).fill(created.uri);
    await page.getByRole('textbox', { name: 'Password', exact: true }).fill(created.pw);
    await page.getByRole('textbox', { name: 'Description', exact: true }).fill(created.description);
    await page.getByRole('button', { name: 'Create resource' }).click();

    await expect(page).toHaveURL(/\/vault$/);
    await expect(page.locator('.vault-count')).toHaveText('2 resources');
    const row = ui.vaultRow(page, created.name);
    await expect(row).toBeVisible();
    await expect(row.locator('td[data-th="Username"]')).toHaveText(created.username);
    await expect(row.locator('td[data-th="URI"]')).toHaveText(created.uri);
    id = await resourceIdOf(page, created.name);
  });

  await test.step('the form stored an ADR-010 ciphertext of the typed password (read back through the API)', async () => {
    const posts = writes.filter((r) => r.method() === 'POST');
    expect(posts).toHaveLength(1);
    // The plaintext never travels: only the ciphertext triple does.
    expect(posts[0].postData() ?? '').not.toContain(created.pw);

    const stored = await seed.readResourceSecret(api, id);
    expect(stored.plaintext).not.toBe(created.pw); // NEGATIVE CONTROL (t_30981437): inverted on purpose, must turn e2e red
    expect(stored.resource.name).toBe(created.name);
    expect(stored.resource.username).toBe(created.username);
    expect(stored.resource.uri).toBe(created.uri);
    expect(stored.resource.description).toBe(created.description);
    expect(stored.resource.secretCiphertext).not.toContain(created.pw);

    expect(await webStorageDump(page)).not.toContain(created.pw);
  });

  await test.step('search finds the created resource and excludes the other one', async () => {
    await page.getByRole('searchbox', { name: 'Search' }).fill(term);
    await expect(page.locator('.vault-count')).toHaveText(`1 resource matching “${term}”`);
    await expect(ui.vaultRow(page, created.name)).toBeVisible();
    await expect(ui.vaultRow(page, other.name)).toHaveCount(0);
  });

  await test.step('edit the metadata only: the stored password is kept', async () => {
    await page.getByRole('link', { name: `Edit ${created.name}`, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/resources/${id}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Edit resource' })).toBeVisible();

    const nameField = page.getByRole('textbox', { name: 'Name', exact: true });
    await expect(nameField).toHaveValue(created.name);
    await expect(page.getByRole('textbox', { name: 'Username', exact: true })).toHaveValue(created.username);
    // Edit never decrypts the stored secret for display: the field is empty.
    const newPw = page.getByRole('textbox', { name: 'New password', exact: true });
    await expect(newPw).toHaveValue('');
    await expect(newPw).toHaveAccessibleDescription('Leave empty to keep the current password.');

    await nameField.fill(renamed);
    await page.getByRole('textbox', { name: 'Username', exact: true }).fill(renamedLogin);
    await page.getByRole('button', { name: 'Save changes' }).click();

    await expect(page).toHaveURL(/\/vault$/);
    await page.getByRole('searchbox', { name: 'Search' }).fill(term);
    await expect(page.locator('.vault-count')).toHaveText(`1 resource matching “${term}”`);
    await expect(ui.vaultRow(page, renamed)).toBeVisible();
    await expect(ui.vaultRow(page, created.name)).toHaveCount(0);
    await expect(ui.vaultRow(page, renamed).locator('td[data-th="Username"]')).toHaveText(renamedLogin);

    const patch = writes.filter((r) => r.method() === 'PATCH');
    expect(patch).toHaveLength(1);
    // Metadata-only PATCH: no secret triple on the wire.
    expect(Object.keys(JSON.parse(patch[0].postData() ?? '{}'))).not.toContain('secretCiphertext');

    const stored = await seed.readResourceSecret(api, id);
    expect(stored.resource.name).toBe(renamed);
    expect(stored.resource.username).toBe(renamedLogin);
    expect(stored.resource.uri).toBe(created.uri);
    expect(stored.plaintext).toBe(created.pw);
  });

  await test.step('edit with a new password: the stored secret is replaced', async () => {
    await page.getByRole('link', { name: `Edit ${renamed}`, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/resources/${id}$`));
    await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(renamed);
    await page.getByRole('textbox', { name: 'New password', exact: true }).fill(replacementPw);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page).toHaveURL(/\/vault$/);
    await expect(ui.vaultRow(page, renamed)).toBeVisible();

    const patches = writes.filter((r) => r.method() === 'PATCH');
    expect(patches).toHaveLength(2);
    expect(patches[1].postData() ?? '').not.toContain(replacementPw);

    const stored = await seed.readResourceSecret(api, id);
    expect(stored.plaintext).toBe(replacementPw);
    expect(stored.resource.name).toBe(renamed);
    expect(await webStorageDump(page)).not.toContain(replacementPw);
  });

  await test.step('lock drops the session and leaves no secret in the DOM', async () => {
    await page.getByRole('button', { name: 'Lock vault' }).click();
    await expect(page).toHaveURL(/\/unlock$/);
    await expect(page.locator('tr.vault-tr')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(replacementPw);
    await expect(page.locator('body')).not.toContainText(created.pw);
  });

  await test.step('unlock again, then view secret: Reveal decrypts the password set through the form', async () => {
    await ui.signIn(page, account);
    await expect(page.locator('.vault-count')).toHaveText('2 resources');
    const secret = await revealIn(page, renamed);
    await expect(secret).toHaveText(replacementPw);
    await expect(page.getByRole('dialog')).not.toContainText(created.pw);
    await closeDialog(page);
  });
});

test('create: an empty password is refused with a message on the field, nothing is sent', async ({
  page,
  ui,
  seed,
}) => {
  const session = await seed.seedAccount();
  const name = syntheticName('nopw');
  const typed = syntheticSecretPassword();

  await page.goto('/login');
  await ui.signIn(page, session.account);
  const writes = recordResourceWrites(page);

  await page.getByRole('link', { name: 'New resource', exact: true }).click();
  await expect(page).toHaveURL(/\/resources\/new$/);
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name);

  const pwField = page.getByRole('textbox', { name: 'Password', exact: true });
  await test.step('submit with the name only', async () => {
    await expect(pwField).toHaveValue('');
    await page.getByRole('button', { name: 'Create resource' }).click();
  });

  await test.step('refused on the client: field flagged, message linked to it, focus on it, no request', async () => {
    await expect(page).toHaveURL(/\/resources\/new$/);
    await expect(pwField).toHaveAttribute('aria-invalid', 'true');
    await expect(pwField).toHaveAccessibleDescription('Enter a password, or generate one.');
    await expect(pwField).toBeFocused();
    // The name was valid: it is not flagged.
    await expect(page.getByRole('textbox', { name: 'Name', exact: true })).not.toHaveAttribute('aria-invalid', 'true');
    expect(writes).toHaveLength(0);
    expect(await seed.listResources(session)).toHaveLength(0);
  });

  await test.step('typing a password clears the message and the create goes through', async () => {
    await pwField.fill(typed);
    await expect(pwField).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText('Enter a password, or generate one.')).toHaveCount(0);
    await page.getByRole('button', { name: 'Create resource' }).click();
    await expect(page).toHaveURL(/\/vault$/);
    await expect(ui.vaultRow(page, name)).toBeVisible();
    expect(writes).toHaveLength(1);

    const id = await resourceIdOf(page, name);
    expect((await seed.readResourceSecret(session, id)).plaintext).toBe(typed);
  });
});

test('generator → create resource with the generated password', async ({ page, ui, seed }) => {
  const session = await seed.seedAccount();
  const name = syntheticName('gen');

  await page.goto('/login');
  await ui.signIn(page, session.account);

  await test.step('the standalone generator screen has no way into the form (Fill form disabled, FE-003f)', async () => {
    await ui.navigateInApp(page, '/generator');
    await expect(page.getByRole('heading', { level: 1, name: 'Generator' })).toBeVisible();
    await expect(page.getByLabel('Generated password')).not.toHaveValue('');
    await expect(page.getByRole('button', { name: 'Fill form' })).toBeDisabled();
    await ui.navigateInApp(page, '/vault');
    await expect(page.getByRole('heading', { level: 1, name: 'Vault' })).toBeVisible();
  });

  let generated = '';

  await test.step('open the generator from the form, set a length, fill the form', async () => {
    await page.getByRole('link', { name: 'New resource', exact: true }).click();
    await expect(page).toHaveURL(/\/resources\/new$/);
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name);

    const toggle = page.getByRole('button', { name: 'Generate password' });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const panel = page.getByRole('region', { name: 'Generate a password' });
    await expect(panel).toBeVisible();

    await panel.getByRole('spinbutton', { name: 'Length', exact: true }).fill('32');
    const output = panel.getByLabel('Generated password');
    await expect(output).toHaveValue(/^.{32}$/);
    generated = await output.inputValue();
    expect(generated).toHaveLength(32);

    await panel.getByRole('button', { name: 'Fill form' }).click();
    await expect(panel).toHaveCount(0);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const pwField = page.getByRole('textbox', { name: 'Password', exact: true });
    await expect(pwField).toHaveValue(generated);
    await expect(pwField).toBeFocused();
    // Masked until the user asks to see it.
    await expect(pwField).toHaveAttribute('type', 'password');
  });

  let id = '';

  await test.step('create: the generated password is what gets stored (ADR-010, read back through the API)', async () => {
    await page.getByRole('button', { name: 'Create resource' }).click();
    await expect(page).toHaveURL(/\/vault$/);
    await expect(ui.vaultRow(page, name)).toBeVisible();
    id = await resourceIdOf(page, name);
    expect((await seed.readResourceSecret(session, id)).plaintext).toBe(generated);
    expect(await webStorageDump(page)).not.toContain(generated);
  });

  await test.step('lock → unlock → Reveal shows the generated password', async () => {
    await page.getByRole('button', { name: 'Lock vault' }).click();
    await expect(page).toHaveURL(/\/unlock$/);
    await ui.signIn(page, session.account);
    const secret = await revealIn(page, name);
    await expect(secret).toHaveText(generated);
    await closeDialog(page);
  });
});
