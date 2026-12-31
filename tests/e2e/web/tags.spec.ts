/**
 * E2E-WEB critical path 3 (QA-002a, t_6adb0178):
 *   tag create → assign to a resource → filter.
 *
 * Create and assign run in the UI (Tags screen, FE-003h), reached through the
 * shell's primary navigation (client-side: a reload would drop the in-memory
 * session). The filter step (scope gap t_f584f2cc) runs from the sidebar
 * TagsList: `GET /api/v1/resources?filter[tag]=` (t_6c134a63) wired in the UI
 * by t_d52ceca9.
 */

import { test, expect } from './support/fixtures';
import { syntheticName } from './support/synthetic';

test('tag create → assign (Tags screen)', async ({ page, ui, seed }) => {
  const session = await seed.seedAccount();
  const tagged = await seed.createResource(session, { name: syntheticName('tagged') });
  const untouched = await seed.createResource(session, { name: syntheticName('untouched') });
  const tagName = syntheticName('tag');

  await page.goto('/login');
  await ui.signIn(page, session.account);
  await expect(page.locator('.vault-count')).toHaveText('2 resources');
  await ui.openFromNav(page, 'Tags');
  await expect(page.getByRole('heading', { level: 1, name: 'Tags' })).toBeVisible();

  await test.step('create a tag', async () => {
    await page.locator('#tag-name').fill(tagName);
    await page.getByRole('button', { name: 'Create tag' }).click();
    await expect(page.getByRole('list', { name: 'Tags' }).getByText(tagName, { exact: true })).toBeVisible();
    await expect(page.locator('#tags-list-heading')).toHaveText('Tags (1)');
  });

  await test.step('assign it to one resource', async () => {
    await page.getByRole('button', { name: new RegExp(`^${tagged.name}`) }).click();
    await page.locator(`#assign-input-${tagged.id}`).fill(tagName);
    const patch = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/v1/resources/${tagged.id}`),
    );
    await page.getByRole('button', { name: 'Assign', exact: true }).click();
    expect((await patch).status()).toBe(200);
  });

  await test.step('the server holds the assignment on that resource only', async () => {
    const [tag] = (await seed.listTags(session)).filter((t) => t.name === tagName);
    expect(tag).toBeDefined();
    expect((await seed.readResource(session, tagged.id)).resource?.tagIds).toEqual([tag.id]);
    expect((await seed.readResource(session, untouched.id)).resource?.tagIds).toEqual([]);
  });
});

test('the Tags screen shows a tag right after it is assigned', async ({ page, ui, seed }) => {
  // Regression guard for t_f14e9e6c: the Tags screen subscribes to the resource
  // list, so the ['resources'] invalidation after an assignment refetches it
  // while the screen is open (it used to keep showing "No tags assigned").
  const session = await seed.seedAccount();
  const tag = await seed.createTag(session, { name: syntheticName('tag') });
  const resource = await seed.createResource(session, { name: syntheticName('tagged') });

  await page.goto('/login');
  await ui.signIn(page, session.account);
  await expect(ui.vaultRow(page, resource.name)).toBeVisible();
  await ui.openFromNav(page, 'Tags');
  await page.getByRole('button', { name: new RegExp(`^${resource.name}`) }).click();
  await page.locator(`#assign-input-${resource.id}`).fill(tag.name);
  await page.getByRole('button', { name: 'Assign', exact: true }).click();
  await expect(page.getByRole('list', { name: `Tags for ${resource.name}` })).toContainText(tag.name);
});

test('adding a second tag keeps the first one', async ({ page, ui, seed }) => {
  // t_f14e9e6c defect 2: PATCH /resources/:id replaces the whole tag set, so the
  // "Add tags" field must send the tags already on the resource plus the new one.
  const session = await seed.seedAccount();
  const first = await seed.createTag(session, { name: syntheticName('first') });
  const second = await seed.createTag(session, { name: syntheticName('second') });
  const resource = await seed.createResource(session, { name: syntheticName('tagged'), tagIds: [first.id] });

  await page.goto('/login');
  await ui.signIn(page, session.account);
  await expect(ui.vaultRow(page, resource.name)).toBeVisible();
  await ui.openFromNav(page, 'Tags');
  await page.getByRole('button', { name: new RegExp(`^${resource.name}`) }).click();
  const tagList = page.getByRole('list', { name: `Tags for ${resource.name}` });
  await expect(tagList).toContainText(first.name);

  await test.step('add the second tag', async () => {
    await page.locator(`#assign-input-${resource.id}`).fill(second.name);
    const patch = page.waitForResponse(
      (r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/v1/resources/${resource.id}`),
    );
    await page.getByRole('button', { name: 'Assign', exact: true }).click();
    expect((await patch).status()).toBe(200);
  });

  await test.step('both tags are on the screen and on the server', async () => {
    await expect(tagList).toContainText(second.name);
    await expect(tagList).toContainText(first.name);
    const tagIds = (await seed.readResource(session, resource.id)).resource?.tagIds ?? [];
    expect([...tagIds].sort()).toEqual([first.id, second.id].sort());
  });
});

test('the vault list shows the tags of a resource', async ({ page, ui, seed }) => {
  // Regression guard for t_af3091c3: GET /api/v1/resources returns `tagIds`
  // only, and the vault list resolves them to tag names via GET /tags.
  const session = await seed.seedAccount();
  const tag = await seed.createTag(session, { name: syntheticName('tag') });
  const resource = await seed.createResource(session, { name: syntheticName('tagged'), tagIds: [tag.id] });

  await page.goto('/login');
  await ui.signIn(page, session.account);
  await expect(ui.vaultRow(page, resource.name).locator('td[data-th="Tags"]')).toContainText(tag.name);
});

test('filter the vault by tag', async ({ page, ui, seed }) => {
  // t_d52ceca9 (scope gap t_f584f2cc): the sidebar TagsList is fed by GET /tags;
  // a click filters the vault through `filter[tag]` (t_6c134a63), ANDed with the
  // search; the active filter is shown and can be cleared.
  const session = await seed.seedAccount();
  const work = await seed.createTag(session, { name: syntheticName('work') });
  const home = await seed.createTag(session, { name: syntheticName('home') });
  const workMail = await seed.createResource(session, { name: syntheticName('mail'), tagIds: [work.id] });
  const both = await seed.createResource(session, { name: syntheticName('bank'), tagIds: [work.id, home.id] });
  const homeMail = await seed.createResource(session, { name: syntheticName('mail'), tagIds: [home.id] });
  const untagged = await seed.createResource(session, { name: syntheticName('notes') });

  await page.goto('/login');
  await ui.signIn(page, session.account);
  await expect(page.locator('.vault-count')).toHaveText('4 resources');
  // Every step below stays in this document (a reload would drop the in-memory session).
  await page.evaluate(() => {
    (window as unknown as Record<string, string>).__tagFilterDoc = 'same-document';
  });

  const sidebarTags = page
    .getByRole('complementary', { name: 'Vault navigation' })
    .getByRole('list', { name: 'Filter by tag' });
  const workTag = sidebarTags.getByRole('button', { name: work.name, exact: true });
  const homeTag = sidebarTags.getByRole('button', { name: home.name, exact: true });
  const activeFilter = page.getByRole('group', { name: 'Active tag filter' });
  const visibleNames = async () => (await page.locator('.vault-name-link').allTextContents()).sort();

  await test.step('the sidebar lists the tags from the API', async () => {
    await expect(workTag).toHaveAttribute('aria-pressed', 'false');
    await expect(homeTag).toHaveAttribute('aria-pressed', 'false');
    await expect(activeFilter).toHaveCount(0);
  });

  await test.step('a click on a tag filters the vault through filter[tag]', async () => {
    const list = page.waitForResponse(
      (r) => r.request().method() === 'GET' && r.url().includes(`filter[tag]=${work.id}`),
    );
    await workTag.click();
    expect((await list).status()).toBe(200);
    await expect(page).toHaveURL(new RegExp(`/vault\\?tag=${work.id}$`));
    await expect(page.locator('.vault-count')).toHaveText(`2 resources tagged “${work.name}”`);
    expect(await visibleNames()).toEqual([workMail.name, both.name].sort());
    await expect(activeFilter).toContainText(`Tag: ${work.name}`);
    await expect(workTag).toHaveAttribute('aria-pressed', 'true');
  });

  await test.step('the tag filter combines with the search', async () => {
    const list = page.waitForResponse(
      (r) =>
        r.request().method() === 'GET' &&
        r.url().includes('filter[search]=mail') &&
        r.url().includes(`filter[tag]=${work.id}`),
    );
    await page.getByLabel('Search', { exact: true }).fill('mail');
    expect((await list).status()).toBe(200);
    await expect(page.locator('.vault-count')).toHaveText(`1 resource tagged “${work.name}” matching “mail”`);
    expect(await visibleNames()).toEqual([workMail.name]);
  });

  await test.step('clearing the tag filter keeps the search', async () => {
    await page.getByRole('button', { name: 'Clear tag filter' }).click();
    await expect(page).toHaveURL(/\/vault$/);
    await expect(activeFilter).toHaveCount(0);
    await expect(workTag).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByLabel('Search', { exact: true })).toHaveValue('mail');
    await expect(page.locator('.vault-count')).toHaveText('2 resources matching “mail”');
    expect(await visibleNames()).toEqual([workMail.name, homeMail.name].sort());
  });

  await test.step('a second click on the active tag clears it too', async () => {
    await page.getByLabel('Search', { exact: true }).fill('');
    await homeTag.click();
    await expect(page.locator('.vault-count')).toHaveText(`2 resources tagged “${home.name}”`);
    expect(await visibleNames()).toEqual([both.name, homeMail.name].sort());
    await homeTag.click();
    await expect(page.locator('.vault-count')).toHaveText('4 resources');
    expect(await visibleNames()).toContain(untagged.name);
  });

  expect(
    await page.evaluate(() => (window as unknown as Record<string, string>).__tagFilterDoc),
  ).toBe('same-document');
});
