/**
 * E2E-WEB critical path 3 (QA-002a, t_6adb0178):
 *   tag create → assign to a resource → filter.
 *
 * Create and assign run in the UI (Tags screen, FE-003h). Scope on master,
 * recorded on the card:
 *   - the app shell has no link to /tags, so the screen is reached by client-side
 *     navigation (a reload would drop the in-memory session);
 *   - there is no way to FILTER by tag yet: the sidebar TagsList is rendered
 *     without tags (AppShell passes none), VaultPage has no tag filter, and
 *     GET /api/v1/resources only understands `filter[search]`. The filter step is
 *     therefore a `test.fixme` that names the gap instead of a silent omission.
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
  await ui.navigateInApp(page, '/tags');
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
  await ui.navigateInApp(page, '/tags');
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
  await ui.navigateInApp(page, '/tags');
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

test.fixme('filter the vault by tag (t_f584f2cc)', async () => {
  // No tag filter exists on master: no UI control (sidebar TagsList gets no tags,
  // VaultPage has no tag filter) and no API filter (only `filter[search]`).
  // Implement this step when the filter ships (scope gap card t_f584f2cc).
});
