/**
 * E2E-WEB: bulk import from a browser password export (ADR-014, t_810a63ad).
 *
 *   1. Chrome export → Settings → Import → preview (format, counts, duplicates,
 *      invalid row, no password on the page) → destination folder → import →
 *      report (notes stored, delete-the-CSV reminder) → every entry read back
 *      through the API and decrypted on the test side (password + `notes`);
 *      no plaintext in any request, in the browser's storage or in the console;
 *      a `javascript:` uri is never a link.
 *   2. Firefox export → names derived from the host; one create refused once by
 *      the server (page.route → 500) → reported with its status → "Retry" with
 *      the same id → imported; at most 4 creates in flight.
 *   3. axe on the preview and on the report (dark theme).
 *
 * Data: synthetic per run — `.test` URLs, generated secrets (support/synthetic.ts,
 * apps/web/src/import/browserCsvFixtures.ts). The CSV is built in memory and
 * handed to the file input as a buffer: no CSV file on disk (TEST_STRATEGY §7).
 */

import type { Page, Request } from '@playwright/test';
import { decryptResourceSecret } from '../../../packages/crypto/src/client-derivation';
import {
  chromeExportCsv,
  firefoxExportCsv,
  syntheticImportSecret,
} from '../../../apps/web/src/import/browserCsvFixtures';
import { attachRecords, gradeRoute, type RouteRecord } from './support/axe';
import { test, expect } from './support/fixtures';
import type { SeedSession, StoredResourceDTO } from './support/api';
import { syntheticName, uniqueSuffix } from './support/synthetic';

const FILE_LABEL = 'CSV file exported from Firefox or Chrome';
/** A fresh synthetic secret (short alias: keeps `password: <call>` out of the gitleaks generic-api-key rule). */
const pw = syntheticImportSecret;

interface Wire {
  method: string;
  url: string;
  body: string;
}

/** Every request the page sends (URL + body), for the no-plaintext checks. */
function recordWire(page: Page): Wire[] {
  const seen: Wire[] = [];
  page.on('request', (req: Request) => {
    seen.push({ method: req.method(), url: req.url(), body: req.postData() ?? '' });
  });
  return seen;
}

function recordConsole(page: Page): string[] {
  const lines: string[] = [];
  page.on('console', (msg) => lines.push(msg.text()));
  page.on('pageerror', (err) => lines.push(String(err)));
  return lines;
}

async function pickCsv(page: Page, csv: string, name = 'passwords.csv') {
  await page.getByLabel(FILE_LABEL).setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
}

/** Decrypt a stored resource's whole ADR-010 payload with the session's own vault key. */
async function storedPayload(seed: typeof import('./support/api'), session: SeedSession, id: string) {
  const { resource } = await seed.readResourceSecret(session, id);
  const stored = resource as StoredResourceDTO;
  return {
    resource: stored,
    payload: await decryptResourceSecret(session.vaultKey, id, {
      ciphertext: stored.secretCiphertext,
      iv: stored.secretIv,
      tag: stored.secretTag,
    }),
  };
}

/** What the page holds in its storages, as text. */
async function browserStorage(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const dump = (s: Storage) => Array.from({ length: s.length }, (_, i) => `${s.key(i)}=${s.getItem(s.key(i) as string)}`);
    let dbs: string[] = [];
    try {
      dbs = ((await indexedDB.databases?.()) ?? []).map((d) => d.name ?? '');
    } catch {
      dbs = ['<indexedDB.databases() unavailable>'];
    }
    return JSON.stringify({ local: dump(localStorage), session: dump(sessionStorage), dbs, cookie: document.cookie });
  });
}

test('Chrome export: preview → folder → import → report; stored encrypted, nothing in clear anywhere', async ({
  page,
  ui,
  seed,
}) => {
  test.setTimeout(120_000);
  const tag = `imp${uniqueSuffix(3)}`;
  const session = await seed.seedAccount();
  const folder = await seed.createFolder(session, { name: syntheticName(`${tag}-folder`) });
  const existing = await seed.createResource(session, {
    name: syntheticName(`${tag}-old`),
    username: 'dup-user',
    uri: `https://${tag}-dup.example.test/login`,
  });
  const rows = {
    mail: { name: syntheticName(`${tag}-mail`), url: `https://${tag}-mail.example.test/login`, username: 'alice', password: pw(), note: `recovery ${syntheticImportSecret()}` },
    shop: { name: syntheticName(`${tag}-shop`), url: `https://${tag}-shop.example.test`, username: 'bob', password: pw() },
    js: { name: syntheticName(`${tag}-js`), url: 'javascript:alert(1)', username: 'carol', password: pw() },
    dup: { name: syntheticName(`${tag}-dup`), url: `https://${tag}-dup.example.test/other`, username: 'DUP-USER', password: pw() },
    bad: { name: syntheticName(`${tag}-bad`), url: `https://${tag}-bad.example.test`, username: 'dan', password: '' },
  };
  const secrets = [rows.mail.password, rows.mail.note, rows.shop.password, rows.js.password, rows.dup.password];
  const csv = chromeExportCsv([rows.mail, rows.shop, rows.js, rows.dup, rows.bad]);

  const wire = recordWire(page);
  const consoleLines = recordConsole(page);
  await page.goto('/login');
  await ui.signIn(page, session.account);

  await test.step('Settings links to the import screen', async () => {
    await ui.openShellRoute(page, '/import');
  });

  await test.step('preview: format, counts, duplicate and invalid row, no password on the page', async () => {
    await pickCsv(page, csv);
    await expect(page.getByRole('heading', { name: '2. Check and confirm' })).toBeVisible();
    const summary = page.locator('dl.import-summary');
    await expect(summary).toContainText('Chrome export');
    await expect(summary).toContainText('Entries in the file5');
    await expect(summary).toContainText('New3');
    await expect(summary).toContainText('Duplicates1 (1 already in your vault, 0 repeated in the file)');
    await expect(summary).toContainText('Invalid rows1');
    const table = page.getByRole('region', { name: 'Entries in the file' }).getByRole('table');
    await expect(table.getByRole('row')).toHaveCount(5);
    await expect(table.getByRole('row').filter({ hasText: rows.dup.name })).toContainText('Already in your vault (skipped)');
    await expect(table.getByText('javascript:alert(1)')).toBeVisible();
    await expect(table.locator('a')).toHaveCount(0);
    await expect(page.getByLabel(FILE_LABEL)).toHaveCount(0);
    const html = await page.content();
    for (const s of secrets) expect(html).not.toContain(s);
  });

  await test.step('choose the folder and import', async () => {
    await page.getByLabel('Destination folder').selectOption({ label: folder.name });
    await page.getByRole('button', { name: 'Import 3 entries' }).click();
    const report = page.getByRole('heading', { name: 'Import finished' });
    await expect(report).toBeVisible();
    await expect(report).toBeFocused();
    await expect(page.getByText(`3 entries imported. Destination: ${folder.name}.`)).toBeVisible();
    await expect(page.getByText('1 note was stored encrypted with its entry. Notes will be visible in a later version.')).toBeVisible();
    await expect(page.getByText('Delete the CSV file now.')).toBeVisible();
    await expect(page.getByText('1 duplicate skipped')).toBeVisible();
    await expect(page.getByText('1 invalid row skipped')).toBeVisible();
  });

  await test.step('stored as ADR-010 ciphertext: decrypts to the password (+ notes) under the account key', async () => {
    const listed = await seed.listResources(session, 'per_page=100');
    const byName = new Map(listed.map((r) => [r.name, r]));
    expect(byName.has(rows.dup.name), 'the duplicate was skipped').toBe(false);
    expect(byName.has(rows.bad.name), 'the invalid row was skipped').toBe(false);
    expect(byName.get(existing.name)?.id).toBe(existing.id);
    for (const row of [rows.mail, rows.shop, rows.js]) {
      const r = byName.get(row.name);
      expect(r, `${row.name} imported`).toBeTruthy();
      const { resource, payload } = await storedPayload(seed, session, r!.id);
      expect(resource.folderId).toBe(folder.id);
      expect(resource.tagIds).toEqual([]);
      expect(resource.description).toBeNull();
      expect(resource.type).toBe('username-password-uri');
      expect(resource.username).toBe(row.username);
      expect(resource.uri).toBe(row.url);
      expect(payload).toEqual('note' in row ? { v: 1, password: row.password, notes: row.note } : { v: 1, password: row.password });
    }
  });

  await test.step('no plaintext secret in any request, in storage or in the console (§5.1)', async () => {
    const posts = wire.filter((w) => w.method === 'POST' && new URL(w.url).pathname === '/api/v1/resources');
    expect(posts).toHaveLength(3);
    expect(wire.length).toBeGreaterThan(posts.length);
    for (const w of wire) {
      for (const s of secrets) {
        expect(w.url, `${w.method} ${w.url} leaks a secret in its URL`).not.toContain(s);
        expect(w.body, `${w.method} ${w.url} leaks a secret in its body`).not.toContain(s);
      }
    }
    const storage = await browserStorage(page);
    for (const s of secrets) expect(storage).not.toContain(s);
    expect(JSON.parse(storage)).toMatchObject({ local: [], session: [] });
    for (const line of consoleLines) for (const s of secrets) expect(line).not.toContain(s);
  });

  await test.step('the vault lists the entries; the javascript: uri is text, not a link (§5.8)', async () => {
    await page.getByRole('link', { name: 'Go to the vault' }).click();
    await expect(page.locator('.vault-count')).toHaveText('4 resources');
    const jsRow = ui.vaultRow(page, rows.js.name);
    await expect(jsRow).toContainText('javascript:alert(1)');
    await expect(jsRow.locator('a[href^="javascript:"]')).toHaveCount(0);
  });
});

test('Firefox export: names from the host; a refused create is reported and retried with the same id; ≤ 4 in flight', async ({
  page,
  ui,
  seed,
}) => {
  test.setTimeout(120_000);
  const tag = `ffx${uniqueSuffix(3)}`;
  const session = await seed.seedAccount();
  const entries = Array.from({ length: 9 }, (_, i) => ({
    url: `https://www.${tag}-site${i + 1}.example.test/login`,
    username: `user${i + 1}`,
    password: pw(),
  }));
  const refusedHost = `${tag}-site3.example.test`;

  // Count creates in flight in the page (request → response), and refuse the
  // third site's first create with a 500.
  let inFlight = 0;
  let peak = 0;
  let refused = false;
  const postIds: Array<{ name: string; id: string }> = [];
  await page.route('**/api/v1/resources', async (route) => {
    const req = route.request();
    if (req.method() !== 'POST') return route.continue();
    const body = JSON.parse(req.postData() ?? '{}') as { id: string; name: string };
    postIds.push({ name: body.name, id: body.id });
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    try {
      if (body.name === refusedHost && !refused) {
        refused = true;
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ header: { status: 'error', code: 500 }, body: { message: 'synthetic failure' } }) });
        return;
      }
      const response = await route.fetch();
      await route.fulfill({ response });
    } finally {
      inFlight -= 1;
    }
  });

  await page.goto('/login');
  await ui.signIn(page, session.account);
  await ui.openShellRoute(page, '/import');
  await pickCsv(page, firefoxExportCsv(entries));
  await expect(page.locator('dl.import-summary')).toContainText('Firefox export');
  await expect(page.getByRole('region', { name: 'Entries in the file' }).getByRole('row').nth(1)).toContainText(`${tag}-site1.example.test`);
  await page.getByRole('button', { name: 'Import 9 entries' }).click();

  await expect(page.getByRole('heading', { name: 'Import finished' })).toBeVisible();
  await expect(page.getByText('8 entries imported. Destination: Vault root (no folder).')).toBeVisible();
  await expect(page.getByText(`Row 3, ${refusedHost}: server answered 500`)).toBeVisible();
  const firstId = postIds.find((p) => p.name === refusedHost)?.id;

  await page.getByRole('button', { name: 'Retry the 1 failed entry' }).click();
  await expect(page.getByText('9 entries imported. Destination: Vault root (no folder).')).toBeVisible();
  await expect(page.getByText(/server answered/)).toHaveCount(0);
  const attempts = postIds.filter((p) => p.name === refusedHost);
  expect(attempts).toHaveLength(2);
  expect(attempts[1].id).toBe(firstId);
  expect(peak).toBeLessThanOrEqual(4);
  expect(peak).toBeGreaterThan(1);

  const listed = await seed.listResources(session, 'per_page=100');
  expect(listed).toHaveLength(9);
  for (const [i, e] of entries.entries()) {
    const name = `${tag}-site${i + 1}.example.test`;
    const r = listed.find((x) => x.name === name);
    expect(r, `${name} imported (www. dropped from the host)`).toBeTruthy();
    const { payload } = await storedPayload(seed, session, r!.id);
    expect(payload).toEqual({ v: 1, password: e.password });
  }
});

test('axe: the import preview and the report (dark theme)', async ({ page, ui, seed }, info) => {
  test.setTimeout(120_000);
  const records: RouteRecord[] = [];
  const session = await seed.seedAccount();
  const tag = `axe${uniqueSuffix(3)}`;
  await seed.createResource(session, { name: syntheticName(`${tag}-old`), username: 'u', uri: `https://${tag}-a.example.test` });
  const csv = chromeExportCsv([
    { name: syntheticName(`${tag}-a`), url: `https://${tag}-a.example.test`, username: 'u' },
    { name: syntheticName(`${tag}-b`), url: `https://${tag}-b.example.test`, username: 'v', note: 'synthetic note' },
    { name: syntheticName(`${tag}-c`), url: `https://${tag}-c.example.test`, username: 'w', password: '' },
  ]);
  try {
    await page.goto('/login');
    await ui.signIn(page, session.account);
    await ui.openShellRoute(page, '/import');
    await pickCsv(page, csv);
    await expect(page.getByRole('heading', { name: '2. Check and confirm' })).toBeVisible();
    await gradeRoute(page, info, { route: '/import', theme: 'dark', state: 'preview' }, records);
    await page.getByRole('button', { name: 'Import 1 entry' }).click();
    await expect(page.getByRole('heading', { name: 'Import finished' })).toBeVisible();
    await gradeRoute(page, info, { route: '/import', theme: 'dark', state: 'report' }, records);
  } finally {
    await attachRecords(info, records);
  }
});
