/**
 * QA probe (t_a1ee8fa8, not part of the suite): Chromium performance profile of the
 * 1 000-resource vault — vault load after unlock, and one tag-filter click.
 * Writes a DevTools timeline trace + a summary (top trace events by total duration,
 * main-thread busy time split by category) under QA_PROFILE_OUT.
 */
import { writeFileSync } from 'node:fs';
import type { CDPSession, Page } from '@playwright/test';
import { test, expect, DERIVATION_TIMEOUT_MS } from './support/fixtures';
import * as seedApi from './support/api';
import { syntheticAccount, syntheticLogin, syntheticName, syntheticUri } from './support/synthetic';

const OUT = process.env.QA_PROFILE_OUT ?? 'test-results/qa-profile';
const N = 1000;

async function trace(cdp: CDPSession, run: () => Promise<void>): Promise<unknown[]> {
  const events: unknown[] = [];
  const onData = (e: { value: unknown[] }) => events.push(...e.value);
  cdp.on('Tracing.dataCollected', onData);
  await cdp.send('Tracing.start', {
    categories: 'devtools.timeline,disabled-by-default-devtools.timeline,v8.execute,blink.user_timing,toplevel',
    transferMode: 'ReportEvents',
  });
  await run();
  const done = new Promise<void>((r) => cdp.once('Tracing.tracingComplete', () => r()));
  await cdp.send('Tracing.end');
  await done;
  cdp.off('Tracing.dataCollected', onData);
  return events;
}

type Ev = { name: string; ph: string; dur?: number; tid: number; pid: number; cat: string; ts: number };

function summarize(label: string, events: unknown[]) {
  const evs = events as Ev[];
  // Renderer main thread = thread that ran the most 'RunTask' time in the page's renderer.
  const byThread = new Map<string, number>();
  for (const e of evs) if (e.ph === 'X' && e.name === 'RunTask' && e.dur) {
    const k = `${e.pid}:${e.tid}`;
    byThread.set(k, (byThread.get(k) ?? 0) + e.dur);
  }
  const main = [...byThread.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const top = new Map<string, { total: number; count: number; max: number }>();
  for (const e of evs) {
    if (e.ph !== 'X' || !e.dur || `${e.pid}:${e.tid}` !== main) continue;
    const t = top.get(e.name) ?? { total: 0, count: 0, max: 0 };
    t.total += e.dur;
    t.count += 1;
    t.max = Math.max(t.max, e.dur);
    top.set(e.name, t);
  }
  const rows = [...top.entries()]
    .sort((a, b) => b[1].total - a[1].total)
    .slice(0, 25)
    .map(([name, t]) => `${name.padEnd(34)} total ${(t.total / 1000).toFixed(1).padStart(8)} ms  n=${String(t.count).padStart(5)}  max ${(t.max / 1000).toFixed(1).padStart(7)} ms`);
  const t0 = Math.min(...evs.filter((e) => typeof e.ts === 'number' && e.ts > 0).map((e) => e.ts));
  const at = (ts: number) => ((ts - t0) / 1000).toFixed(1);
  const longTasks = evs
    .filter((e) => e.ph === 'X' && e.name === 'RunTask' && `${e.pid}:${e.tid}` === main && (e.dur ?? 0) > 50_000)
    .sort((a, b) => a.ts - b.ts)
    .map((e) => `${(e.dur! / 1000).toFixed(1)} ms @${at(e.ts)}`);
  const requests = (evs as Array<Ev & { args?: { data?: { url?: string } } }>)
    .filter((e) => e.name === 'ResourceSendRequest' && /\/auth\/unlock|\/api\/v1\/resources/.test(e.args?.data?.url ?? ''))
    .sort((a, b) => a.ts - b.ts)
    .map((e) => `${new URL(e.args!.data!.url!).pathname}${new URL(e.args!.data!.url!).search.slice(0, 40)} @${at(e.ts)}`);
  return `== ${label} (renderer main thread ${main}; @ = ms from trace start) ==\nlong tasks > 50 ms: ${longTasks.join(', ')}\nrequests sent: ${requests.join(', ')}\n${rows.join('\n')}\n`;
}

test('QA-PROFILE large vault', async ({ page }) => {
  test.setTimeout(600_000);
  const session = await seedApi.unlockAccount(await seedApi.registerAccount(syntheticAccount()));
  const folders = await Promise.all([0, 1, 2, 3].map((i) => seedApi.createFolder(session, { name: syntheticName(`pf${i}`) })));
  const tags = await Promise.all([0, 1, 2, 3, 4, 5, 6, 7].map((i) => seedApi.createTag(session, { name: syntheticName(`pt${i}`) })));
  for (let s = 0; s < N; s += 20) {
    await Promise.all(
      Array.from({ length: 20 }, (_, j) => s + j).map((i) =>
        seedApi.createResource(session, {
          name: syntheticName(`p-${i}`),
          username: syntheticLogin(),
          uri: syntheticUri(),
          folderId: i % 3 === 0 ? folders[i % 4].id : null,
          tagIds: [tags[i % 8].id],
        }),
      ),
    );
  }
  const cdp = await page.context().newCDPSession(page);
  await page.goto('/login');
  await page.locator('#email').fill(session.account.email);
  await page.locator('#masterPassword').fill(session.account.masterPassword);
  const load = await trace(cdp, async () => {
    await page.locator('form button[type="submit"]').click();
    await expect(page).toHaveURL(/\/vault$/, { timeout: DERIVATION_TIMEOUT_MS });
    await expect(page.locator('.vault-count')).toHaveText(`${N} resources`, { timeout: 30_000 });
    await expect(page.locator('tr.vault-tr')).toHaveCount(N);
    await page.waitForTimeout(300);
  });
  const btn = page.getByRole('list', { name: 'Filter by tag' }).getByRole('button', { name: tags[0].name, exact: true });
  const filter = await trace(cdp, async () => {
    await btn.click();
    await expect(page.locator('.vault-count')).toHaveText(`${N / 8} resources tagged “${tags[0].name}”`, { timeout: 30_000 });
    await page.waitForTimeout(300);
  });
  writeFileSync(`${OUT}-load.trace.json`, JSON.stringify({ traceEvents: load }));
  writeFileSync(`${OUT}-tagfilter.trace.json`, JSON.stringify({ traceEvents: filter }));
  const summary = summarize('unlock + vault load (1000 rows)', load) + '\n' + summarize('tag filter click (1000 → 125 rows)', filter);
  writeFileSync(`${OUT}-summary.txt`, summary);
  console.log(summary);
});
