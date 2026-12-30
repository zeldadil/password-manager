/**
 * Security E2E 2 — XSS in resource fields (QA-002b, t_ee1e9be0, criterion 2).
 *
 * Every field a user (or a compromised server) controls is filled with HTML/JS
 * injection strings, then every screen that renders it is checked twice:
 *
 *   - rendering: the payload is shown back as literal text, character for
 *     character (escaped, not stripped and not mangled);
 *   - no execution: no payload called `window.__xssHit` (a binding that records
 *     the call on the test side), no element carries an `on*` attribute or the
 *     `data-xss` marker every payload tag has (= the markup was parsed), no
 *     inline or foreign `<script>`, no `javascript:` URL, no iframe/object/embed,
 *     no uncaught error, and no request to the payloads' `src=x` image.
 *
 * Fields: name, username, URI, description (the resource's notes field) and the
 * password (rendered by Reveal) — through the form (UI entry) and through the
 * API (stored injection, e.g. written by another client) — plus a tag name and a
 * folder name, which the form renders next to the resource. The search box is
 * covered too: the vault echoes the search term ("matching “…”"). So is the
 * notice of a rolled-back optimistic edit (FE-003i), which names the resource.
 *
 * Custom fields: the resource model on master has none (ADR-004 Resource, the
 * form, the detail modal). The only slot is the ADR-010 §6 payload, which keeps
 * unknown keys through encryption; the API-seeded resource carries `notes` and
 * `customFields` keys with payloads there, and the spec checks Reveal still
 * renders only the password, literally. A future custom-field UI needs its own
 * case here.
 *
 * Payloads are synthetic test strings (AR-2/AR-4): they only call the test
 * binding, never reach a network host, and contain no secret-looking value.
 *
 * Mutations that must turn this spec red: tests/evidence/t_ee1e9be0/mutations/.
 */

import type { Page } from '@playwright/test';
import { test, expect } from './support/fixtures';
import { expectNoXss, observePage, xssScan, type PageObservations } from './support/security';
import { syntheticAccount, uniqueSuffix } from './support/synthetic';

// ─── Payloads ───────────────────────────────────────────────────────────────

/**
 * One injection string per field: an image with an error handler, a script
 * element, an attribute break-out into an SVG with a load handler, a
 * javascript: link, and an HTML entity that must stay literal. Each tag carries
 * `data-xss` so a parsed payload is detectable even if its handler never runs.
 */
function payload(field: string): string {
  const tag = `${field}-${uniqueSuffix(2)}`;
  return [
    `xss-${tag}`,
    `<img src=x data-xss="${tag}" onerror="__xssHit('${tag}:img')">`,
    `<script data-xss="${tag}">__xssHit('${tag}:script')</script>`,
    `"><svg data-xss="${tag}" onload="__xssHit('${tag}:svg')">`,
    `<a data-xss="${tag}" href="javascript:__xssHit('${tag}:href')">x</a>`,
    `&lt;b&gt;`,
  ].join(' ');
}

/** A URI that is itself a javascript: URL, followed by markup. */
function uriPayload(): string {
  const tag = `uri-${uniqueSuffix(2)}`;
  return `javascript:__xssHit('${tag}:uri')//<img src=x data-xss="${tag}" onerror="__xssHit('${tag}:img')">`;
}

interface XssResource {
  name: string;
  username: string;
  uri: string;
  description: string;
  password: string;
}

function xssResource(label: string): XssResource {
  return {
    name: payload(`${label}-name`),
    username: payload(`${label}-username`),
    uri: uriPayload(),
    description: payload(`${label}-notes`),
    password: payload(`${label}-password`),
  };
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Serve every document WITHOUT its Content-Security-Policy header (positive control only). */
async function serveWithoutCsp(page: Page): Promise<void> {
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    const response = await route.fetch();
    const headers = { ...response.headers() };
    delete headers['content-security-policy'];
    await route.fulfill({ response, headers });
  });
}

/** No request may target the payloads' `src=x` image: it would mean an <img> was built. */
function expectNoPayloadRequest(obs: PageObservations): void {
  const hits = obs.requestUrls.filter((u) => /\/x(\?|$)/.test(new URL(u).pathname + new URL(u).search));
  expect(hits, 'no request for the payload image src=x').toEqual([]);
}

async function checkPage(page: Page, obs: PageObservations, where: string): Promise<void> {
  await expectNoXss(page, obs, where);
  expectNoPayloadRequest(obs);
}

/** Vault row + detail modal (+ Reveal) render every field literally and run nothing. */
async function checkVaultAndDetail(page: Page, obs: PageObservations, r: XssResource): Promise<void> {
  const row = page.locator('tr.vault-tr').filter({ has: page.getByRole('link', { name: `Open ${r.name}`, exact: true }) });
  await expect(row).toHaveCount(1);
  await expect(row.locator('td.vault-td-name')).toHaveText(r.name);
  await expect(row.locator('td[data-th="Username"]')).toHaveText(r.username);
  await expect(row.locator('td[data-th="URI"]')).toHaveText(r.uri);
  await checkPage(page, obs, 'vault list');

  const dialog = page.getByRole('dialog');
  await row.getByRole('button', { name: `View ${r.name}`, exact: true }).click();
  await expect(dialog.locator('#resource-detail-title')).toHaveText(r.name);
  const texts = dialog.locator('.resource-detail__text');
  await expect(texts.nth(0)).toHaveText(r.username);
  await expect(texts.nth(1)).toHaveText(r.uri);
  await expect(dialog.locator('.resource-detail__description')).toHaveText(r.description);
  await checkPage(page, obs, 'detail modal');

  await dialog.getByRole('button', { name: 'Reveal password' }).click();
  await expect(dialog.locator('code.resource-detail__secret')).toHaveText(r.password);
  await checkPage(page, obs, 'detail modal after Reveal');

  // Copy buttons hand the literal value to the clipboard, not a link to follow.
  await dialog.getByRole('button', { name: 'Hide password' }).click();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

/** The edit form shows the stored values back as field values (never as markup). */
async function checkEditForm(page: Page, obs: PageObservations, r: XssResource, extra?: { tag: string; folder: string }) {
  await page.getByRole('link', { name: `Edit ${r.name}`, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Edit resource' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(r.name);
  await expect(page.getByRole('textbox', { name: 'Username', exact: true })).toHaveValue(r.username);
  await expect(page.getByRole('textbox', { name: 'URI', exact: true })).toHaveValue(r.uri);
  await expect(page.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue(r.description);
  if (extra) {
    await expect(page.locator('label.resource-form__tag').filter({ hasText: extra.tag })).toHaveText(extra.tag);
    await expect(page.getByRole('combobox', { name: 'Folder' }).locator('option').filter({ hasText: extra.folder })).toHaveCount(1);
  }
  await checkPage(page, obs, 'edit form');
}

// ─── Tests ──────────────────────────────────────────────────────────────────

test.describe('XSS in resource fields', () => {
  test('positive control: a payload parsed as HTML is detected (marker, handler, execution)', async ({ page }) => {
    // Without this, a clean scan below could just mean the detector is blind.
    // The served CSP (SEC-001 V3, t_8e08359a) blocks the payload's inline handlers,
    // so this control of the DETECTOR runs on a document served without it; the
    // tests below keep the served policy (their marker / on* scans do not depend
    // on execution).
    await serveWithoutCsp(page);
    const obs = await observePage(page);
    await page.goto('/login');
    await expect(page.locator('#masterPassword')).toBeVisible();
    await checkPage(page, obs, 'login screen before injection');
    const p = payload('control');
    await page.evaluate((html) => {
      const sink = document.createElement('div');
      sink.innerHTML = html; // the sink the app must never use for user data
      document.body.appendChild(sink);
    }, p);
    await expect.poll(() => obs.xssHits.length, { message: 'the img onerror / svg onload payload executes' }).toBeGreaterThan(0);
    const scan = await xssScan(page);
    expect(scan.markerElements.length, 'parsed payload tags are found by their marker').toBeGreaterThanOrEqual(3);
    expect(scan.handlerAttributes.length, 'injected on* attributes are found').toBeGreaterThanOrEqual(2);
    expect(scan.javascriptUrls, 'the javascript: link is found').toEqual(['a[href]']);
    await expect(expectNoXss(page, obs, 'control')).rejects.toThrow();
    expect(() => expectNoPayloadRequest(obs)).toThrow();
  });

  test('payloads typed into the form are stored and rendered as text, never executed', async ({ page, ui, seed }) => {
    const obs = await observePage(page);
    const account = syntheticAccount();
    const r = xssResource('form');

    await test.step('register and unlock through the UI', async () => {
      await ui.register(page, account);
      await ui.signIn(page, account);
    });

    await test.step('create the resource through the form', async () => {
      await page.getByRole('link', { name: 'New resource', exact: true }).click();
      await page.getByRole('textbox', { name: 'Name', exact: true }).fill(r.name);
      await page.getByRole('textbox', { name: 'Username', exact: true }).fill(r.username);
      await page.getByRole('textbox', { name: 'URI', exact: true }).fill(r.uri);
      await page.getByRole('textbox', { name: 'Password', exact: true }).fill(r.password);
      await page.getByRole('textbox', { name: 'Description', exact: true }).fill(r.description);
      await checkPage(page, obs, 'filled form');
      await page.getByRole('button', { name: 'Create resource' }).click();
      await expect(page).toHaveURL(/\/vault$/);
    });

    await test.step('the server stored the payloads verbatim (escaping is the renderer’s job)', async () => {
      const api = await seed.unlockRegisteredAccount(account);
      const [listed] = await seed.listResources(api);
      const stored = await seed.readResourceSecret(api, listed.id);
      expect(stored.resource.name).toBe(r.name);
      expect(stored.resource.description).toBe(r.description);
      expect(stored.plaintext).toBe(r.password);
    });

    await test.step('vault list and detail modal', async () => {
      await checkVaultAndDetail(page, obs, r);
    });

    await test.step('search echo: the term is shown back as text', async () => {
      const term = payload('search');
      await page.getByRole('searchbox', { name: 'Search' }).fill(term);
      await expect(page.locator('.vault-empty')).toHaveText(`No resources match “${term}”.`);
      await checkPage(page, obs, 'search with no match');
      await page.getByRole('button', { name: 'Clear search' }).click();
    });

    await test.step('edit form', async () => {
      await checkEditForm(page, obs, r);
    });

    await test.step('rolled-back edit: the notice naming the resource renders it as text (FE-003i)', async () => {
      // The PATCH is refused with a 400, so the optimistic edit is rolled back and
      // /vault shows a notice built from the resource name (optimisticEdit.ts).
      const newUsername = payload('form-username-edit');
      const resourceUrl = (url: URL) => /^\/api\/v1\/resources\/[0-9a-f-]{36}$/.test(url.pathname);
      await page.route(resourceUrl, (route) =>
        route.request().method() === 'PATCH'
          ? route.fulfill({ status: 400, json: { header: { status: 'error', message: 'rejected' }, body: null } })
          : route.fallback(),
      );
      await page.getByRole('textbox', { name: 'Username', exact: true }).fill(newUsername);
      await page.getByRole('button', { name: 'Save changes' }).click();
      await expect(page).toHaveURL(/\/vault$/);
      const notice = page.locator('.vault-save-notice');
      await expect(notice.locator('p')).toHaveText(`The server rejected the changes to “${r.name}”. Nothing was saved.`);
      await expect(notice.getByRole('link', { name: `Edit ${r.name} again`, exact: true })).toBeVisible();
      // Rolled back: the row shows the stored username again, literally.
      const row = page.locator('tr.vault-tr').filter({ has: page.getByRole('link', { name: `Open ${r.name}`, exact: true }) });
      await expect(row.locator('td[data-th="Username"]')).toHaveText(r.username);
      await checkPage(page, obs, 'vault with a rolled-back edit notice');
      await page.unroute(resourceUrl);
    });

    await obs.settle();
    expect(obs.pageErrors).toEqual([]);
  });

  test('payloads stored through the API (another client) render as text in every screen', async ({ page, ui, seed }) => {
    const obs = await observePage(page);
    const { session } = await seed.seedAccountWithVaultKeyBytes();
    const r = xssResource('api');
    const tagName = payload('tag');
    const folderName = payload('folder');

    const resource = await test.step('seed a tag, a folder and the resource through the API', async () => {
      const tag = await seed.createTag(session, { name: tagName });
      const folder = await seed.createFolder(session, { name: folderName });
      return seed.createResource(session, {
        name: r.name,
        username: r.username,
        uri: r.uri,
        description: r.description,
        password: r.password,
        folderId: folder.id,
        tagIds: [tag.id],
        // ADR-010 §6 payload keys the UI does not render (the slot custom fields would use).
        payloadExtras: { notes: payload('payload-notes'), customFields: [{ label: payload('cf-label'), value: payload('cf-value') }] },
      });
    });
    expect(resource.name).toBe(r.name);

    await test.step('unlock through the UI', async () => {
      await page.goto('/login');
      await ui.signIn(page, session.account);
    });

    await test.step('vault list, detail modal and Reveal', async () => {
      await checkVaultAndDetail(page, obs, r);
    });

    await test.step('Tags screen', async () => {
      // No shell link to /tags on master (t_f584f2cc): client-side navigation.
      await ui.navigateInApp(page, '/tags');
      await expect(page.locator('.tags-card__name').filter({ hasText: `xss-tag-` })).toHaveText(tagName);
      await checkPage(page, obs, 'tags screen');
      await ui.navigateInApp(page, '/vault');
      await expect(page.getByRole('heading', { level: 1, name: 'Vault' })).toBeVisible();
    });

    await test.step('edit form (tag and folder names included)', async () => {
      await checkEditForm(page, obs, r, { tag: tagName, folder: folderName });
    });

    await obs.settle();
    expect(obs.pageErrors).toEqual([]);
  });
});
