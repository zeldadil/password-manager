/**
 * QA t_d8d4dcc4 — ADR-012 Docker stack, LAN browser flow (AC1) and persistence (AC2).
 *
 * PM_QA_PHASE=setup  : register → sign in → create an entry → create a folder and move
 *                      the entry into it → create a tag, assign it → filter the vault by tag.
 *                      The synthetic account is written to PM_QA_STATE (scratch, never committed).
 * PM_QA_PHASE=verify : after `docker compose down` + `up`: sign in with the same account and
 *                      find the entry, the folder (assigned) and the tag filter again.
 *
 * Everything goes through the UI, over https://<LAN-IP>:<port>, one account per engine.
 */
import { test, expect, type Page, type Response } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const PHASE = process.env.PM_QA_PHASE ?? 'setup';
const STATE = process.env.PM_QA_STATE ?? 'lan-state.json';
const DERIVE = 60_000;
const EXPECTED_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

type Acct = { email: string; username: string; mp: string; entry: string; untagged: string; folder: string; tag: string };
type State = Record<string, Acct>;
const readState = (): State => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {});

function log(msg: string) {
  console.log(`QA-LAN ${msg}`);
}

async function watchCsp(page: Page): Promise<string[]> {
  const violations: string[] = [];
  await page.exposeFunction('__qaCsp', (v: string) => violations.push(v));
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) =>
      (window as unknown as { __qaCsp: (v: string) => void }).__qaCsp(`${e.violatedDirective} ${e.blockedURI}`),
    );
  });
  return violations;
}

function checkDocHeaders(resp: Response | null, label: string) {
  expect(resp, label).not.toBeNull();
  const h = resp!.headers();
  log(`${label} status=${resp!.status()} csp-exact=${h['content-security-policy'] === EXPECTED_CSP} server=${h['server'] ?? '(absent)'} hsts=${h['strict-transport-security'] ?? '(absent)'}`);
  expect(resp!.status()).toBe(200);
  expect(h['content-security-policy']).toBe(EXPECTED_CSP);
  expect(h['server']).toBeUndefined();
}

async function signIn(page: Page, a: Acct) {
  await page.locator('#email').fill(a.email);
  await page.locator('#masterPassword').fill(a.mp);
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/vault$/, { timeout: DERIVE });
  await expect(page.getByRole('heading', { level: 1, name: 'Vault' })).toBeVisible();
}

async function nav(page: Page, name: string, heading = name) {
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
}

async function createEntry(page: Page, name: string) {
  await nav(page, 'Vault');
  await page.getByRole('link', { name: 'New resource', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'New resource' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
  await page.getByRole('textbox', { name: 'Username', exact: true }).fill(`user-${name}`);
  await page.getByRole('textbox', { name: 'URI', exact: true }).fill(`https://${name}.example.test/`);
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill(`pw-${randomBytes(9).toString('base64url')}`);
  await page.getByRole('button', { name: 'Create resource' }).click();
  await expect(page).toHaveURL(/\/vault$/);
  await expect(page.getByRole('link', { name: `Open ${name}`, exact: true })).toBeVisible();
}

async function resourceId(page: Page, name: string): Promise<string> {
  const href = await page.getByRole('link', { name: `Open ${name}`, exact: true }).getAttribute('href');
  const id = href?.split('/').pop();
  expect(id).toBeTruthy();
  return id!;
}

const sidebarTags = (page: Page) =>
  page.getByRole('complementary', { name: 'Vault navigation' }).getByRole('list', { name: 'Filter by tag' });
const visibleNames = async (page: Page) => (await page.locator('.vault-name-link').allTextContents()).sort();

async function filterByTag(page: Page, a: Acct) {
  const tagBtn = sidebarTags(page).getByRole('button', { name: a.tag, exact: true });
  await expect(tagBtn).toHaveAttribute('aria-pressed', 'false');
  const list = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().includes('filter[tag]='));
  await tagBtn.click();
  expect((await list).status()).toBe(200);
  await expect(page.locator('.vault-count')).toHaveText(`1 resource tagged “${a.tag}”`);
  expect(await visibleNames(page)).toEqual([a.entry]);
  await expect(tagBtn).toHaveAttribute('aria-pressed', 'true');
  log(`tag filter: visible=${JSON.stringify(await visibleNames(page))}`);
  await page.getByRole('button', { name: 'Clear tag filter' }).click();
  await expect(page.locator('.vault-count')).toHaveText('2 resources');
}

async function assertFolderOf(page: Page, a: Acct) {
  await nav(page, 'Vault');
  await page.getByRole('link', { name: `Open ${a.entry}`, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Edit resource' })).toBeVisible();
  const select = page.getByLabel('Folder', { exact: true });
  await expect(select.locator('option:checked')).toHaveText(a.folder);
  log(`entry folder = ${await select.locator('option:checked').textContent()}`);
  await nav(page, 'Vault');
}

test('LAN flow', async ({ page, browserName, baseURL }) => {
  const violations = await watchCsp(page);
  log(`engine=${browserName} phase=${PHASE} base=${baseURL?.replace(/\d+\.\d+\.\d+\.\d+/, 'LAN-HOST')}`);

  if (PHASE === 'setup') {
    const tagSuffix = randomBytes(3).toString('hex');
    const a: Acct = {
      email: `qa-${browserName}-${tagSuffix}@example.test`,
      username: `qa_${browserName}_${tagSuffix}`,
      mp: `Synthetic-${randomBytes(18).toString('base64url')}`,
      entry: `entry-${browserName}-${tagSuffix}`,
      untagged: `other-${browserName}-${tagSuffix}`,
      folder: `folder-${browserName}-${tagSuffix}`,
      tag: `tag-${browserName}-${tagSuffix}`,
    };
    const st = readState();
    st[browserName] = a;
    writeFileSync(STATE, JSON.stringify(st, null, 2), { mode: 0o600 });

    await test.step('register (UI)', async () => {
      const resp = await page.goto('/register');
      checkDocHeaders(resp, 'GET /register');
      const sc = await page.evaluate(() => ({ secure: window.isSecureContext, subtle: typeof crypto.subtle?.importKey }));
      log(`isSecureContext=${sc.secure} crypto.subtle.importKey=${sc.subtle}`);
      expect(sc.secure).toBe(true);
      await page.getByLabel('Email').fill(a.email);
      await page.getByLabel('Username').fill(a.username);
      await page.getByLabel('Master password', { exact: true }).fill(a.mp);
      await page.getByLabel('Confirm master password').fill(a.mp);
      await page.getByRole('button', { name: 'Create account' }).click();
      await expect(page).toHaveURL(/\/login$/, { timeout: DERIVE });
      await expect(page.getByRole('main').getByRole('status')).toHaveText('Account created. Sign in to unlock your vault.');
      log('registered');
    });

    await test.step('sign in (UI)', async () => {
      await signIn(page, a);
      log('signed in');
    });

    await test.step('create two entries (UI)', async () => {
      await createEntry(page, a.entry);
      await createEntry(page, a.untagged);
      await expect(page.locator('.vault-count')).toHaveText('2 resources');
      log('entries created');
    });

    await test.step('create a folder and move the entry into it (UI)', async () => {
      await nav(page, 'Folders');
      await page.getByLabel('Folder name', { exact: true }).fill(a.folder);
      await page.getByRole('button', { name: 'Create folder', exact: true }).click();
      await expect(page.getByRole('main').getByRole('list', { name: 'Your folders' }).getByText(a.folder, { exact: true })).toBeVisible();
      await expect(page.getByRole('complementary').getByRole('tree', { name: 'Folders' }).getByText(a.folder, { exact: true })).toBeVisible();
      await nav(page, 'Vault');
      await page.getByRole('link', { name: `Open ${a.entry}`, exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Edit resource' })).toBeVisible();
      await page.getByLabel('Folder', { exact: true }).selectOption({ label: a.folder });
      const patch = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/api/v1/resources/'));
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      expect((await patch).status()).toBe(200);
      await expect(page).toHaveURL(/\/vault$/);
      await assertFolderOf(page, a);
      log('folder created and assigned');
    });

    await test.step('create a tag and assign it (UI)', async () => {
      await nav(page, 'Vault');
      const id = await resourceId(page, a.entry);
      await nav(page, 'Tags');
      await page.locator('#tag-name').fill(a.tag);
      await page.getByRole('button', { name: 'Create tag' }).click();
      await expect(page.getByRole('list', { name: 'Tags' }).getByText(a.tag, { exact: true })).toBeVisible();
      await page.getByRole('button', { name: new RegExp(`^${a.entry}`) }).click();
      await page.locator(`#assign-input-${id}`).fill(a.tag);
      const patch = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/v1/resources/${id}`));
      await page.getByRole('button', { name: 'Assign', exact: true }).click();
      expect((await patch).status()).toBe(200);
      log('tag created and assigned');
    });

    await test.step('filter the vault by tag (UI)', async () => {
      await nav(page, 'Vault');
      await expect(page.locator('.vault-count')).toHaveText('2 resources');
      await filterByTag(page, a);
    });
  } else {
    const a = readState()[browserName];
    expect(a, `no saved account for ${browserName}`).toBeDefined();
    await test.step('deep link /vault serves the app with the CSP, then sign in', async () => {
      const deep = await page.goto('/vault');
      checkDocHeaders(deep, 'GET /vault (deep link)');
      const resp = await page.goto('/login');
      checkDocHeaders(resp, 'GET /login');
      await signIn(page, a);
      log('signed in after restart');
    });
    await test.step('entries, folder and tag survived down/up', async () => {
      await expect(page.locator('.vault-count')).toHaveText('2 resources');
      expect(await visibleNames(page)).toEqual([a.entry, a.untagged].sort());
      await expect(page.getByRole('complementary').getByRole('tree', { name: 'Folders' }).getByText(a.folder, { exact: true })).toBeVisible();
      await assertFolderOf(page, a);
      await filterByTag(page, a);
      log('data intact after restart');
    });
  }
  log(`csp violations=${violations.length} ${JSON.stringify(violations)}`);
  expect(violations).toEqual([]);
});
