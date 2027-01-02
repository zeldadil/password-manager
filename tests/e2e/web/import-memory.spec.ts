/**
 * E2E-WEB: the import screen does not keep the decoded CSV in memory once the
 * import is over (ADR-014 §5.4, t_2914ae3d — QA finding on t_9bf1a659).
 *
 * The parser's cells are `slice`s of the decoded file text; in V8 a slice may
 * point at its whole parent string, so ONE kept cell (a name on the report, a
 * failed entry kept for "Retry") kept the whole file — every password and note
 * in clear — alive until the user left /import. The fix copies every field the
 * parser returns (`detachString`, apps/web/src/import/browserCsv.ts).
 *
 * Method (Chromium only: CDP `HeapProfiler`): every password and note of the
 * run carries a random per-run marker that appears nowhere else; after two
 * forced GCs, a full heap snapshot of the page is searched for it.
 * Every displayed field (name, username, uri) is at least 13 characters long:
 * V8 copies a shorter slice instead of pointing at its parent, so short test
 * values would hide a missing copy (mutant M2 survived with `user<i>`).
 *
 *   1. Chrome export, no failure: the marker IS in the heap while the preview
 *      is shown (positive control: the rows must be there to be imported), and
 *      is NOT in the heap on the report.
 *   2. Chrome export (a note on every row) and Firefox export (every field
 *      quoted), two creates refused (500): on the report only the two failed
 *      entries' secrets are reachable (kept for "Retry"); no secret of a row
 *      that was imported is. After a successful Retry, no secret at all.
 *
 * Negative controls: tests/evidence/t_2914ae3d/ (mutate.cjs) — removing the
 * copies, or keeping every entry for Retry, turns these tests red.
 *
 * Data: synthetic per run (`.test` URLs, random markers); the CSV is built in
 * memory and handed to the file input as a buffer (TEST_STRATEGY §7).
 */

import type { CDPSession, Page } from '@playwright/test';
import { chromeExportCsv, firefoxExportCsv } from '../../../apps/web/src/import/browserCsvFixtures';
import { test, expect } from './support/fixtures';
import { syntheticName, uniqueSuffix } from './support/synthetic';

const FILE_LABEL = 'CSV file exported from Firefox or Chrome';

test.beforeEach(({ browserName }, testInfo) => {
  if (browserName === 'chromium') return;
  testInfo.annotations.push({
    type: 'engine-limitation',
    description:
      'heap snapshots need the Chrome DevTools Protocol (HeapProfiler), which Firefox and WebKit do not expose to Playwright; the fix itself (browserCsv detachString) is engine-independent and its value equality is unit-tested (t_2914ae3d, register D5)',
  });
  test.skip(true, 'see engine-limitation');
});

/** A random run marker: every password and note of the run contains it, nothing else does. */
function runMarker(): string {
  return `Hm${uniqueSuffix(6)}`;
}

/** `<marker>-<label>-<random hex>`: one secret of the run. */
function secretOf(marker: string, label: string): string {
  return `${marker}-${label}-${uniqueSuffix(8)}`;
}

async function pickCsv(page: Page, csv: string) {
  await page.getByLabel(FILE_LABEL).setInputFiles({ name: 'passwords.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
}

/**
 * Forced GC (twice), then a full heap snapshot of the page; returns how many
 * times each needle occurs in it (strings table included).
 */
async function heapHits(cdp: CDPSession, needles: string[]): Promise<Record<string, number>> {
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.collectGarbage');
  const chunks: string[] = [];
  const onChunk = (p: { chunk: string }) => chunks.push(p.chunk);
  cdp.on('HeapProfiler.addHeapSnapshotChunk', onChunk);
  try {
    await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
  } finally {
    cdp.off('HeapProfiler.addHeapSnapshotChunk', onChunk);
  }
  const snapshot = chunks.join('');
  // Non-vacuity: a real snapshot (the app's own code strings are in it).
  expect(snapshot.length, 'heap snapshot is not empty').toBeGreaterThan(1_000_000);
  expect(snapshot, 'heap snapshot holds the app strings').toContain(FILE_LABEL);
  return Object.fromEntries(needles.map((n) => [n, snapshot.split(n).length - 1]));
}

test('Chrome export, no failure: the secrets are in memory on the preview, gone on the report', async ({ page, ui, seed }) => {
  test.setTimeout(180_000);
  const M = runMarker();
  const tag = `hm${uniqueSuffix(3)}`;
  const N = 60;
  const rows = Array.from({ length: N }, (_, i) => ({
    name: syntheticName(`${tag}-entry-${i}`),
    url: `https://${tag}-s${i}.example.test/login`,
    username: `user${i}@${tag}.example.test`,
    password: secretOf(M, `pw${i}`),
    note: i % 3 === 0 ? `recovery ${secretOf(M, `note${i}`)}` : '',
  }));
  const session = await seed.seedAccount();
  const cdp = await page.context().newCDPSession(page);

  await page.goto('/login');
  await ui.signIn(page, session.account);
  await ui.openShellRoute(page, '/import');
  await pickCsv(page, chromeExportCsv(rows));
  await expect(page.getByRole('heading', { name: '2. Check and confirm' })).toBeVisible();
  await expect(page.locator('dl.import-summary')).toContainText(`Entries in the file${N}`);

  const onPreview = await heapHits(cdp, [M]);
  expect(onPreview[M], 'positive control: the rows to import are in memory on the preview').toBeGreaterThan(0);

  await page.getByRole('button', { name: `Import ${N} entries` }).click();
  await expect(page.getByRole('heading', { name: 'Import finished' })).toBeVisible({ timeout: 120_000 });
  await expect(page.getByText(`${N} entries imported.`, { exact: false })).toBeVisible();
  // The report still renders the rows' metadata (skipped / failed lists are
  // empty here, but the preview state and its closures are still mounted).
  await expect(page.getByRole('button', { name: 'Import another file' })).toBeVisible();

  const onReport = await heapHits(cdp, [M]);
  expect(onReport[M], 'no password or note of the file is reachable once the report is shown (ADR-014 §5.4)').toBe(0);
});

for (const format of ['chrome', 'firefox'] as const) {
  test(`${format === 'chrome' ? 'Chrome' : 'Firefox'} export, failures kept for Retry: only the failed entries\u2019 secrets stay in memory`, async ({ page, ui, seed }) => {
    test.setTimeout(180_000);
    const M = runMarker();
    const tag = `h${format[0]}${uniqueSuffix(3)}`;
    const N = 30;
    const failing = new Set([3, 17]);
    const okNeedle = `${M}-ok`;
    const koNeedle = `${M}-ko`;
    const kind = (i: number) => (failing.has(i) ? 'ko' : 'ok');
    // Chrome: a note on every row, with a line break (a quoted field); Firefox:
    // every field quoted, name derived from the host.
    const csv =
      format === 'chrome'
        ? chromeExportCsv(
            Array.from({ length: N }, (_, i) => ({
              name: `${tag}-entry-${i}`,
              url: `https://${tag}-s${i}.example.test/login`,
              username: `user${i}@${tag}.example.test`,
              password: secretOf(M, `${kind(i)}pw${i}`),
              note: `recovery\n${secretOf(M, `${kind(i)}note${i}`)}`,
            })),
          )
        : firefoxExportCsv(
            Array.from({ length: N }, (_, i) => ({
              url: `https://www.${tag}-s${i}.example.test/login`,
              username: `user${i}@${tag}.example.test`,
              password: secretOf(M, `${kind(i)}pw${i}`),
            })),
          );
    const nameOf = (i: number) => (format === 'chrome' ? `${tag}-entry-${i}` : `${tag}-s${i}.example.test`);
    const refusedNames = new Set([...failing].map(nameOf));

    let refuse = true;
    await page.route('**/api/v1/resources', async (route) => {
      const req = route.request();
      if (req.method() !== 'POST') return route.continue();
      const body = JSON.parse(req.postData() ?? '{}') as { name?: string };
      if (refuse && refusedNames.has(body.name ?? '')) {
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ header: { status: 'error', code: 500 }, body: { message: 'synthetic failure' } }) });
        return;
      }
      await route.continue();
    });

    const session = await seed.seedAccount();
    const cdp = await page.context().newCDPSession(page);
    await page.goto('/login');
    await ui.signIn(page, session.account);
    await ui.openShellRoute(page, '/import');
    await pickCsv(page, csv);
    await expect(page.locator('dl.import-summary')).toContainText(format === 'chrome' ? 'Chrome export' : 'Firefox export');

    const onPreview = await heapHits(cdp, [okNeedle, koNeedle]);
    expect(onPreview[okNeedle], 'positive control: the rows to import are in memory on the preview').toBeGreaterThan(0);
    expect(onPreview[koNeedle], 'positive control: the failing rows are in memory on the preview').toBeGreaterThan(0);

    await page.getByRole('button', { name: `Import ${N} entries` }).click();
    await expect(page.getByRole('heading', { name: 'Import finished' })).toBeVisible({ timeout: 120_000 });
    await expect(page.getByText(`${N - failing.size} entries imported.`, { exact: false })).toBeVisible();
    for (const name of refusedNames) await expect(page.getByText(`, ${name}: server answered 500`)).toBeVisible();

    const onReport = await heapHits(cdp, [okNeedle, koNeedle]);
    expect(onReport[koNeedle], 'positive control: the failed entries are kept for Retry, their secrets are reachable').toBeGreaterThan(0);
    expect(onReport[okNeedle], 'no secret of an imported row is reachable on the report (ADR-014 §5.4)').toBe(0);

    refuse = false;
    await page.getByRole('button', { name: `Retry the ${failing.size} failed entries` }).click();
    await expect(page.getByText(`${N} entries imported.`, { exact: false })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/server answered/)).toHaveCount(0);

    const afterRetry = await heapHits(cdp, [M]);
    expect(afterRetry[M], 'after a successful Retry no secret of the file is reachable').toBe(0);
  });
}
