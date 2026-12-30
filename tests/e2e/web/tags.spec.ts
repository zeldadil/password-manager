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
  // KNOWN DEFECT (see the QA-002a card): TagsPage reads its resource list from
  // VaultPage's query cache. After an assignment it invalidates ['resources'], but
  // that query is inactive while the Tags screen is open, so it is never
  // refetched: the PATCH succeeds (asserted above) and the screen keeps showing
  // "No tags assigned". test.fail() flips red once the defect is fixed.
  test.fail(true, 'TagsPage resource list is not refetched after an assignment');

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

test('the vault list shows the tags of a resource', async ({ page, ui, seed }) => {
  // KNOWN DEFECT (see the QA-002a card): VaultPage reads `tags` (names) from each
  // row, but GET /api/v1/resources returns `tagIds` only, so the Tags column is
  // always "—". test.fail() flips red once the defect is fixed.
  test.fail(true, 'VaultPage expects tag names; the API returns tagIds only');

  const session = await seed.seedAccount();
  const tag = await seed.createTag(session, { name: syntheticName('tag') });
  const resource = await seed.createResource(session, { name: syntheticName('tagged'), tagIds: [tag.id] });

  await page.goto('/login');
  await ui.signIn(page, session.account);
  await expect(ui.vaultRow(page, resource.name).locator('td[data-th="Tags"]')).toContainText(tag.name);
});

test.fixme('filter the vault by tag', async () => {
  // No tag filter exists on master: no UI control (sidebar TagsList gets no tags,
  // VaultPage has no tag filter) and no API filter (only `filter[search]`).
  // Implement this step when the filter ships — see the follow-up card named on
  // the QA-002a card.
});
