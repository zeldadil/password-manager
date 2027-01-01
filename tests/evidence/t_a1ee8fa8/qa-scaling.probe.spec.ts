/**
 * QA probe (t_a1ee8fa8, not part of the suite): where does the time go on a large vault?
 * Same engine, same host, same actions at N = 100 and N = 1000 resources:
 *   - tag click → first filter[tag] fetch() call (only React/router work happens in between);
 *   - keystroke in the search box → next animation frame (input latency), per keystroke;
 *   - main-thread busy time during the tag click, split rendering (style/layout/paint) vs the rest.
 * Chromium only (CDP tracing). Writes QA_PROFILE_OUT-scaling.txt.
 */
import { writeFileSync } from 'node:fs';
import type { CDPSession, Page } from '@playwright/test';
import { test, expect, DERIVATION_TIMEOUT_MS } from './support/fixtures';
import * as seedApi from './support/api';
import { installPerfProbe, readPerf } from './support/perf';
import { syntheticAccount, syntheticLogin, syntheticName, syntheticUri } from './support/synthetic';

const OUT = process.env.QA_PROFILE_OUT ?? 'test-results/qa-profile';

async function trace(cdp: CDPSession, run: () => Promise<void>): Promise<any[]> {
  const events: any[] = [];
  const onData = (e: any) => events.push(...e.value);
  cdp.on('Tracing.dataCollected', onData);
  await cdp.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline,toplevel', transferMode: 'ReportEvents' });
  await run();
  const done = new Promise<void>((r) => cdp.once('Tracing.tracingComplete', () => r()));
  await cdp.send('Tracing.end');
  await done;
  cdp.off('Tracing.dataCollected', onData);
  return events;
}

function split(events: any[]) {
  const busy = new Map<string, number>();
  for (const e of events) if (e.ph === 'X' && e.name === 'RunTask') busy.set(`${e.pid}:${e.tid}`, (busy.get(`${e.pid}:${e.tid}`) ?? 0) + e.dur);
  const main = [...busy.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const sum = (names: string[]) =>
    events.filter((e) => e.ph === 'X' && `${e.pid}:${e.tid}` === main && names.includes(e.name)).reduce((a, e) => a + e.dur, 0) / 1000;
  const total = busy.get(main)! / 1000;
  const rendering = sum(['UpdateLayoutTree', 'Layout', 'PrePaint', 'Paint', 'Layerize', 'Commit']);
  const gc = sum(['MinorGC', 'MajorGC']);
  return { busyMs: +total.toFixed(1), renderingMs: +rendering.toFixed(1), gcMs: +gc.toFixed(1), otherMs: +(total - rendering - gc).toFixed(1) };
}

async function seed(n: number) {
  const session = await seedApi.unlockAccount(await seedApi.registerAccount(syntheticAccount()));
  const tags = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map((i) => seedApi.createTag(session, { name: syntheticName(`st${i}`) })));
  for (let s = 0; s < n; s += 20) {
    await Promise.all(
      Array.from({ length: Math.min(20, n - s) }, (_, j) => s + j).map((i) =>
        seedApi.createResource(session, { name: syntheticName(`s-${i}`), username: syntheticLogin(), uri: syntheticUri(), folderId: null, tagIds: [tags[i % 8].id] }),
      ),
    );
  }
  return { session, tags };
}

async function probe(page: Page, n: number): Promise<string> {
  const { session, tags } = await seed(n);
  await installPerfProbe(page);
  await page.addInitScript(() => {
    const w = window as any;
    w.__clicks = [];
    w.__keys = [];
    document.addEventListener('click', (e) => {
      if ((e.target as Element)?.closest?.('ul[aria-label="Filter by tag"] button')) w.__clicks.push(performance.now());
    }, true);
    document.addEventListener('input', (e) => {
      if ((e.target as HTMLElement)?.id !== 'vault-search-input') return;
      const t = performance.now();
      requestAnimationFrame(() => w.__keys.push(performance.now() - t));
    }, true);
  });
  await page.goto('/login');
  await page.locator('#email').fill(session.account.email);
  await page.locator('#masterPassword').fill(session.account.masterPassword);
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/vault$/, { timeout: DERIVATION_TIMEOUT_MS });
  await expect(page.locator('.vault-count')).toHaveText(`${n} resources`, { timeout: 30_000 });
  await page.waitForTimeout(500);
  const cdp = await page.context().newCDPSession(page);
  const lines: string[] = [];
  const clickToFetch: number[] = [];
  const splits: any[] = [];
  for (let k = 0; k < 3; k++) {
    const tag = tags[k];
    const ev = await trace(cdp, async () => {
      await page.getByRole('list', { name: 'Filter by tag' }).getByRole('button', { name: tag.name, exact: true }).click();
      await expect(page.locator('.vault-count')).toHaveText(new RegExp(`tagged “${tag.name}”$`), { timeout: 30_000 });
      await page.waitForTimeout(200);
    });
    splits.push(split(ev));
    const clicks = await page.evaluate(() => (window as any).__clicks as number[]);
    const perf = await readPerf(page);
    const click = clicks[clicks.length - 1];
    const call = perf.fetches.find((f) => f.t >= click && new URL(f.url).searchParams.get('filter[tag]') === tag.id)!;
    clickToFetch.push(+(call.t - click).toFixed(1));
    await page.getByRole('button', { name: 'Clear tag filter' }).click();
    await expect(page.locator('.vault-count')).toHaveText(`${n} resources`, { timeout: 30_000 });
    await page.waitForTimeout(200);
  }
  await page.getByRole('searchbox', { name: 'Search' }).click();
  await page.keyboard.type('zzzzqqqq', { delay: 40 });
  await page.waitForTimeout(1500);
  const keys = (await page.evaluate(() => (window as any).__keys as number[])).map((x) => +x.toFixed(1));
  lines.push(`N=${n}: tag click → filter[tag] fetch() (ms): ${clickToFetch.join(' / ')}`);
  lines.push(`N=${n}: keystroke → next frame (ms), 8 keys typed 40 ms apart: ${keys.join(' / ')}`);
  lines.push(`N=${n}: main thread during each tag click (trace, ms): ${JSON.stringify(splits)}`);
  return lines.join('\n');
}

test('QA-PROFILE scaling 100 vs 1000', async ({ browser }) => {
  test.setTimeout(900_000);
  const out: string[] = [];
  for (const n of [100, 1000]) {
    const context = await browser.newContext();
    const page = await context.newPage();
    out.push(await probe(page, n));
    await context.close();
  }
  const text = out.join('\n') + '\n';
  writeFileSync(`${OUT}-scaling.txt`, text);
  console.log(text);
});
