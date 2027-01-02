/**
 * Phase 3 hardening (t_a1ee8fa8) — performance on a large vault: 1 000 resources.
 *
 * QA-002e (performance.spec.ts, t_c02b7770) holds the budgets on 100 resources.
 * This spec measures the same operations, plus the tag filter, on a vault ten
 * times larger, on every engine (web-chromium, web-firefox, web-webkit):
 *
 *   1. Vault load: end of the `POST /auth/unlock` response → first painted frame
 *      listing all 1 000 rows with folder and tag names resolved. Covers the
 *      local unwrap of the vault key, the route change, the 10 pages of
 *      `GET /api/v1/resources` (LIST_PER_PAGE = 100, read one after the other),
 *      `GET /folders` + `GET /tags` and the render of 1 000 rows.
 *   2. Search: the app's `fetch()` call for the debounced term → painted frame
 *      showing the matching rows and count (same definition as QA-002e, option A
 *      on t_c02b7770). The list shrinks from 1 000 rows to 2–5.
 *   3. Tag filter: the click on a tag in the sidebar ("Filter by tag") → painted
 *      frame showing the TAG_GROUP_SIZE rows of that tag and the
 *      "N resources tagged “X”" count. There is no debounce on this path, so the
 *      click is the start: it covers the URL change, `GET …?filter[tag]=` (2
 *      pages) and the render. The fetch() call → painted part is recorded too.
 *
 * Every number comes from the page clock (support/perf.ts + the click recorder
 * below), never from the runner's wall clock.
 *
 * Budgets — see the constants. AC2 of t_a1ee8fa8: proposed from the dispersion
 * measured on CI (3 runs × 7 samples per engine) and locally, then frozen by
 * the architect decision A1/A2/A3 on the card (2027-01-01
 * 14:32; tests/evidence/t_a1ee8fa8/README.md). The render optimization t_87e6d6ca
 * lowered the search budget from 200 to 150 ms (architect decision on that card).
 * Over budget = the `e2e` job fails, like QA-002e.
 *
 * Data (AR-2/AR-4): one synthetic account, 1 000 synthetic resources seeded
 * through the API with real ADR-010 encrypted secrets (support/api.ts encrypts
 * each secret with `@password-manager/crypto/client`, as the Web UI does), 10
 * folders and 20 + SAMPLES tags. Seeded once for the file (beforeAll): seeding 1 000
 * encrypted records per test would triple the run time and measure nothing.
 * Each sample uses its own search term / tag, so no sample is answered from the
 * query cache of an earlier one.
 */

import type { Page, TestInfo } from '@playwright/test';
import { test, expect, DERIVATION_TIMEOUT_MS } from './support/fixtures';
import type { SeedSession } from './support/api';
import * as seedApi from './support/api';
import { installPerfProbe, lastOf, median, readPerf, round, type PerfSnapshot } from './support/perf';
import { syntheticAccount, syntheticLogin, syntheticName, syntheticUri, uniqueSuffix } from './support/synthetic';

// ─── Budgets (AC2: frozen, architect decision A1/A2/A3 on t_a1ee8fa8) ───────
// CI reference (3 runs × 7 samples per engine, worst engine named):
/** Median of the vault-load samples. CI worst run median 1169 ms (WebKit), local 1462 ms (Chromium). */
const VAULT_LOAD_BUDGET_MS = 2_000;
/**
 * No single vault-load sample above this. CI max 1368 ms (Chromium). A local
 * Firefox sample took 9802 ms while the host stalled (that sample's own
 * `/auth/unlock` round trip took 1276 ms, against 26–33 ms for its neighbours),
 * so the tight bound sits on the median, as for the QA-002e search budget.
 */
const VAULT_LOAD_SAMPLE_CEILING_MS = 5_000;
/**
 * Median of the search samples. 150 ms since t_87e6d6ca (was 200 ms), architect decision on
 * the card: a new result set no longer re-renders every row, so the debounce fires on time
 * and the 1000 → 3 row swap is one table-body replacement. 100 ms (the QA-002e budget, set
 * on 100 resources) was not taken: the worst CI run median on the branch is 94 ms (Firefox),
 * a 6 % margin, i.e. a flaky test. 150 ms is ≈ 1.6 × that figure and still tighter than
 * before. What remains is the browser tearing down the 1 000-row body, linear in the row
 * count; no list virtualization in V1 (architect decision).
 * Before t_87e6d6ca: CI worst run median 89 ms (Firefox), local 116 ms (Firefox), budget 200 ms.
 */
const SEARCH_BUDGET_MS = 150;
/** No single search sample above this (same ceiling as QA-002e). CI max 101 ms. */
const SEARCH_SAMPLE_CEILING_MS = 1_000;
/** Median of the tag-filter samples. CI worst run median 496 ms (Firefox), local 527 ms (Firefox). */
const TAG_FILTER_BUDGET_MS = 1_000;
/** No single tag-filter sample above this. CI max 640 ms (Firefox). */
const TAG_FILTER_SAMPLE_CEILING_MS = 2_000;

const VAULT_SIZE = 1_000;
const FOLDERS = 10;
const BACKGROUND_TAGS = 20;
/** Resources per sample tag: 125 = two API pages, no 100-row page-boundary artefact. */
const TAG_GROUP_SIZE = 125;
const SAMPLES = Number(process.env.QA_PERF_LARGE_SAMPLES ?? 7);
const TYPING_DELAY_MS = 40;
const SAMPLE_TIMEOUT_MS = 30_000;
const SEED_CONCURRENCY = 20;

interface LargeVault {
  session: SeedSession;
  searchGroups: Array<{ term: string; size: number }>;
  sampleTags: Array<{ id: string; name: string }>;
}

async function seedLargeVault(): Promise<LargeVault> {
  if (SAMPLES * 8 > VAULT_SIZE || SAMPLES > 8) throw new Error('at most 8 tag samples (i % 8 spreads them)');
  const session = await seedApi.unlockAccount(await seedApi.registerAccount(syntheticAccount()));
  const folders = await Promise.all(
    Array.from({ length: FOLDERS }, (_, i) => seedApi.createFolder(session, { name: syntheticName(`big-folder${i}`) })),
  );
  const background = await Promise.all(
    Array.from({ length: BACKGROUND_TAGS }, (_, i) => seedApi.createTag(session, { name: syntheticName(`big-tag${i}`) })),
  );
  const sampleTags = await Promise.all(
    Array.from({ length: SAMPLES }, (_, i) => seedApi.createTag(session, { name: syntheticName(`big-filter${i}`) })),
  );
  const searchGroups = Array.from({ length: SAMPLES }, (_, i) => ({ term: `q${uniqueSuffix(4)}`, size: 2 + (i % 4) }));
  const names: string[] = [];
  for (const g of searchGroups) for (let i = 0; i < g.size; i++) names.push(syntheticName(`${g.term}-${i}`));
  while (names.length < VAULT_SIZE) names.push(syntheticName(`big-${names.length}`));

  for (let start = 0; start < names.length; start += SEED_CONCURRENCY) {
    await Promise.all(
      names.slice(start, start + SEED_CONCURRENCY).map((name, j) => {
        const i = start + j;
        const tagIds: string[] = [];
        // Sample tag k on every resource with i % 8 === k → TAG_GROUP_SIZE each.
        if (i % 8 < sampleTags.length) tagIds.push(sampleTags[i % 8].id);
        // Background tags on ~30 % of the rows, some with two.
        if (i % 3 === 1) tagIds.push(background[i % BACKGROUND_TAGS].id);
        if (i % 11 === 0) tagIds.push(background[(i + 7) % BACKGROUND_TAGS].id);
        return seedApi.createResource(session, {
          name,
          username: syntheticLogin(),
          uri: i % 4 === 0 ? null : syntheticUri(),
          folderId: i % 3 === 0 ? folders[i % FOLDERS].id : null,
          tagIds,
        });
      }),
    );
  }
  // Read the whole vault back (API pages of 100) before measuring anything.
  let total = 0;
  for (let page = 1; page <= 20; page++) {
    const rows = await seedApi.listResources(session, `page=${page}&per_page=100`);
    total += rows.length;
    if (rows.length < 100) break;
  }
  expect(total, 'seeded vault size, read back through the API').toBe(VAULT_SIZE);
  const tagged = await seedApi.listResources(session, `filter[tag]=${sampleTags[0].id}&per_page=100&page=2`);
  expect(100 + tagged.length, 'resources carrying sample tag 0').toBe(TAG_GROUP_SIZE);
  return { session, searchGroups, sampleTags: sampleTags.map(({ id, name }) => ({ id, name })) };
}

function report(testInfo: TestInfo, name: string, data: unknown): Promise<void> {
  console.log(`QA-PERF ${JSON.stringify({ test: name, project: testInfo.project.name, ...(data as object) })}`);
  return testInfo.attach(`${name}.json`, { body: JSON.stringify(data, null, 2), contentType: 'application/json' });
}

type Frame = PerfSnapshot['frames'][number];

async function waitForFrame(page: Page, predicate: (f: Frame) => boolean, what: string): Promise<PerfSnapshot> {
  const deadline = Date.now() + SAMPLE_TIMEOUT_MS;
  for (;;) {
    const perf = await readPerf(page);
    if (perf.frames.some((f) => predicate(f) && f.paint !== null)) return perf;
    if (Date.now() > deadline) {
      const tail = perf.frames.slice(-3).map(({ path, rows, count, unresolved, pageLoading }) => ({
        path,
        rows,
        count,
        unresolved,
        pageLoading,
      }));
      throw new Error(`timed out after ${SAMPLE_TIMEOUT_MS} ms waiting for ${what}; last frames: ${JSON.stringify(tail)}`);
    }
    await page.waitForTimeout(50);
  }
}

/** Clicks on a sidebar tag button, page clock (the tag filter has no other start event). */
async function installClickProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const clicks: Array<{ t: number; label: string }> = [];
    (window as unknown as { __qaClicks: typeof clicks }).__qaClicks = clicks;
    document.addEventListener(
      'click',
      (event) => {
        const button = (event.target as Element | null)?.closest?.('ul[aria-label="Filter by tag"] button');
        if (button) clicks.push({ t: performance.now(), label: button.textContent ?? '' });
      },
      true,
    );
  });
}

const readClicks = (page: Page) =>
  page.evaluate(() => (window as unknown as { __qaClicks: Array<{ t: number; label: string }> }).__qaClicks);

async function signIn(page: Page, session: SeedSession): Promise<void> {
  await page.goto('/login');
  await page.locator('#email').fill(session.account.email);
  await page.locator('#masterPassword').fill(session.account.masterPassword);
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/vault$/, { timeout: DERIVATION_TIMEOUT_MS });
}

const SETTLED_FULL = `${VAULT_SIZE} resources`;

const isFullList = (f: Frame) =>
  f.path === '/vault' && !f.pageLoading && f.rows === VAULT_SIZE && f.count === SETTLED_FULL && f.unresolved === 0;

async function openVault(page: Page, session: SeedSession): Promise<void> {
  await installPerfProbe(page);
  await installClickProbe(page);
  await signIn(page, session);
  await waitForFrame(page, isFullList, `the vault listing all ${VAULT_SIZE} resources`);
}

// ─── Vault load ─────────────────────────────────────────────────────────────

interface VaultLoadSample {
  derivationMs: number;
  unlockRttMs: number;
  /** GET /api/v1/resources calls made for the listing (expected: 11 = 10 full pages + 1 empty). */
  listRequests: number;
  /** Unlock response end → last list page response end (Resource Timing). Recorded only. */
  listFetchMs: number;
  vaultLoadMs: number;
}

async function measureVaultLoad(page: Page, session: SeedSession): Promise<VaultLoadSample> {
  await signIn(page, session);
  const perf = await waitForFrame(page, isFullList, `the vault listing all ${VAULT_SIZE} seeded resources`);
  const submit = lastOf(perf.submits);
  const unlock = lastOf(perf.resources.filter((r) => new URL(r.name).pathname === '/auth/unlock'));
  const shown = perf.frames.find((f) => isFullList(f) && f.paint !== null);
  expect(submit, 'submit timestamp recorded').toBeDefined();
  expect(unlock, 'POST /auth/unlock seen in Resource Timing').toBeDefined();
  expect(shown, 'full-list frame recorded').toBeDefined();
  const pages = perf.resources.filter(
    (r) =>
      new URL(r.name).pathname === '/api/v1/resources' &&
      r.startTime >= unlock!.responseEnd &&
      r.responseEnd <= shown!.paint!,
  );
  return {
    derivationMs: round(unlock!.startTime - submit!),
    unlockRttMs: round(unlock!.responseEnd - unlock!.startTime),
    listRequests: pages.length,
    listFetchMs: pages.length ? round(Math.max(...pages.map((p) => p.responseEnd)) - unlock!.responseEnd) : -1,
    vaultLoadMs: round(shown!.paint! - unlock!.responseEnd),
  };
}

// ─── Search ─────────────────────────────────────────────────────────────────

interface SearchSample {
  term: string;
  requests: number;
  debounceWindowMs: number;
  searchMs: number;
  responseMs: number;
  totalMs: number;
}

const isSearchPath = (name: string, term: string) => {
  const url = new URL(name);
  return url.pathname === '/api/v1/resources' && url.searchParams.get('filter[search]') === term;
};

async function measureSearch(page: Page, term: string, size: number): Promise<SearchSample> {
  const box = page.getByRole('searchbox', { name: 'Search' });
  await expect(box).toHaveValue('');
  const before = await readPerf(page);
  const t0 = before.inputs.length;
  await box.click();
  await page.keyboard.type(term, { delay: TYPING_DELAY_MS });

  const expectedCount = `${size} resource${size === 1 ? '' : 's'} matching “${term}”`;
  const matches = (f: Frame) => f.rows === size && f.count === expectedCount;
  const perf = await waitForFrame(page, matches, `search “${term}” showing ${expectedCount}`);
  const typed = perf.inputs.slice(t0);
  const first = typed[0];
  const lastKey = lastOf(typed);
  expect(lastKey?.value, 'last input event carries the full term').toBe(term);
  const searchCalls = perf.fetches.filter((r) => r.t >= first.t && new URL(r.url).searchParams.has('filter[search]'));
  const request = searchCalls.find((r) => isSearchPath(r.url, term) && r.t >= lastKey!.t);
  expect(request, `GET /api/v1/resources?filter[search]=${term} called after the last keystroke`).toBeDefined();
  const shown = perf.frames.find((f) => f.dom >= request!.t && matches(f) && f.paint !== null);
  expect(shown, 'matching frame recorded after the request').toBeDefined();
  const response = perf.resources.find((r) => isSearchPath(r.name, term) && r.responseEnd >= request!.t);
  return {
    term,
    requests: searchCalls.length,
    debounceWindowMs: round(request!.t - lastKey!.t),
    searchMs: round(shown!.paint! - request!.t),
    responseMs: response ? round(response.responseEnd - request!.t) : -1,
    totalMs: round(shown!.paint! - lastKey!.t),
  };
}

async function clearSearch(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(page.locator('.vault-count')).toHaveText(SETTLED_FULL, { timeout: SAMPLE_TIMEOUT_MS });
}

// ─── Tag filter ─────────────────────────────────────────────────────────────

interface TagFilterSample {
  tag: string;
  /** GET …?filter[tag]= calls for this tag (expected 2: a full page of 100 + 25). */
  requests: number;
  /** Click → first filter[tag] fetch() call (router + React). Recorded only. */
  clickToFetchMs: number;
  /** First filter[tag] fetch() call → tagged rows painted. Recorded only. */
  fetchToShownMs: number;
  /** Click → tagged rows painted. The budget. */
  tagFilterMs: number;
}

const sidebarTag = (page: Page, name: string) =>
  page
    .getByRole('complementary', { name: 'Vault navigation' })
    .getByRole('list', { name: 'Filter by tag' })
    .getByRole('button', { name, exact: true });

async function measureTagFilter(page: Page, tag: { id: string; name: string }): Promise<TagFilterSample> {
  const button = sidebarTag(page, tag.name);
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  const clicksBefore = (await readClicks(page)).length;
  await button.click();

  const expectedCount = `${TAG_GROUP_SIZE} resources tagged “${tag.name}”`;
  const matches = (f: Frame) =>
    f.path === '/vault' && f.rows === TAG_GROUP_SIZE && f.count === expectedCount && f.unresolved === 0;
  const perf = await waitForFrame(page, matches, `tag filter “${tag.name}” showing ${expectedCount}`);
  const click = (await readClicks(page)).slice(clicksBefore).find((c) => c.label === tag.name);
  expect(click, `click on the sidebar tag “${tag.name}” recorded`).toBeDefined();
  const calls = perf.fetches.filter((r) => {
    const url = new URL(r.url);
    return r.t >= click!.t && url.pathname === '/api/v1/resources' && url.searchParams.get('filter[tag]') === tag.id;
  });
  expect(calls.length, `GET …?filter[tag]=${tag.id} called after the click`).toBeGreaterThan(0);
  const shown = perf.frames.find((f) => f.dom >= click!.t && matches(f) && f.paint !== null);
  expect(shown, 'tagged frame recorded after the click').toBeDefined();
  return {
    tag: tag.name,
    requests: calls.length,
    clickToFetchMs: round(calls[0].t - click!.t),
    fetchToShownMs: round(shown!.paint! - calls[0].t),
    tagFilterMs: round(shown!.paint! - click!.t),
  };
}

async function clearTagFilter(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Clear tag filter' }).click();
  await expect(page).toHaveURL(/\/vault$/);
  await expect(page.locator('.vault-count')).toHaveText(SETTLED_FULL, { timeout: SAMPLE_TIMEOUT_MS });
}

// ─── Tests ──────────────────────────────────────────────────────────────────

test.describe(`performance on a large vault (${VAULT_SIZE} resources, t_a1ee8fa8)`, () => {
  test.describe.configure({ timeout: 600_000 });

  let vault: LargeVault;
  test.beforeAll(async () => {
    test.setTimeout(600_000);
    vault = await seedLargeVault();
  });

  test(`vault load: ${VAULT_SIZE} resources listed < ${VAULT_LOAD_BUDGET_MS} ms after the unlock response (median)`, async ({
    page,
  }, testInfo) => {
    await installPerfProbe(page);
    const samples: VaultLoadSample[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      samples.push(
        await test.step(`sample ${i + 1}/${SAMPLES}: unlock in the UI, ${VAULT_SIZE} rows listed`, () =>
          measureVaultLoad(page, vault.session)),
      );
    }
    await report(testInfo, 'large-vault-load', {
      vaultSize: VAULT_SIZE,
      budgetMs: VAULT_LOAD_BUDGET_MS,
      ceilingMs: VAULT_LOAD_SAMPLE_CEILING_MS,
      medianVaultLoadMs: median(samples.map((s) => s.vaultLoadMs)),
      samples,
    });
    const all = `(all samples: ${JSON.stringify(samples)})`;
    for (const [i, s] of samples.entries()) {
      expect(s.listRequests, `sample ${i + 1}: the ${VAULT_SIZE} rows come from 11 list pages of 100`).toBe(11);
      expect(s.vaultLoadMs, `vault load sample ${i + 1} above the per-sample ceiling ${all}`).toBeLessThan(
        VAULT_LOAD_SAMPLE_CEILING_MS,
      );
    }
    expect(median(samples.map((s) => s.vaultLoadMs)), `median vault load over budget ${all}`).toBeLessThan(
      VAULT_LOAD_BUDGET_MS,
    );
  });

  test(`search: matching rows shown < ${SEARCH_BUDGET_MS} ms after the debounce fires (${VAULT_SIZE} resources)`, async ({
    page,
  }, testInfo) => {
    await openVault(page, vault.session);
    const samples: SearchSample[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const g = vault.searchGroups[i];
      samples.push(
        await test.step(`sample ${i + 1}/${SAMPLES}: type “${g.term}”`, () => measureSearch(page, g.term, g.size)),
      );
      await clearSearch(page);
    }
    const med = median(samples.map((s) => s.searchMs));
    await report(testInfo, 'large-search', {
      vaultSize: VAULT_SIZE,
      budgetMs: SEARCH_BUDGET_MS,
      ceilingMs: SEARCH_SAMPLE_CEILING_MS,
      medianSearchMs: med,
      samples,
    });
    const all = `(all samples: ${JSON.stringify(samples)})`;
    for (const [i, s] of samples.entries()) {
      expect(s.requests, `sample ${i + 1}: a burst typed faster than the debounce sends one search`).toBe(1);
      expect(s.searchMs, `search sample ${i + 1} above the per-sample ceiling ${all}`).toBeLessThan(SEARCH_SAMPLE_CEILING_MS);
    }
    expect(med, `median search time over budget ${all}`).toBeLessThan(SEARCH_BUDGET_MS);
  });

  test(`tag filter: tagged rows shown < ${TAG_FILTER_BUDGET_MS} ms after the click (${VAULT_SIZE} resources)`, async ({
    page,
  }, testInfo) => {
    await openVault(page, vault.session);
    const samples: TagFilterSample[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const tag = vault.sampleTags[i];
      samples.push(
        await test.step(`sample ${i + 1}/${SAMPLES}: filter by “${tag.name}”`, () => measureTagFilter(page, tag)),
      );
      await clearTagFilter(page);
    }
    const med = median(samples.map((s) => s.tagFilterMs));
    await report(testInfo, 'large-tag-filter', {
      vaultSize: VAULT_SIZE,
      tagGroupSize: TAG_GROUP_SIZE,
      budgetMs: TAG_FILTER_BUDGET_MS,
      ceilingMs: TAG_FILTER_SAMPLE_CEILING_MS,
      medianTagFilterMs: med,
      samples,
    });
    const all = `(all samples: ${JSON.stringify(samples)})`;
    for (const [i, s] of samples.entries()) {
      expect(s.requests, `sample ${i + 1}: ${TAG_GROUP_SIZE} tagged rows come from 2 list pages`).toBe(2);
      expect(s.tagFilterMs, `tag filter sample ${i + 1} above the per-sample ceiling ${all}`).toBeLessThan(
        TAG_FILTER_SAMPLE_CEILING_MS,
      );
    }
    expect(med, `median tag-filter time over budget ${all}`).toBeLessThan(TAG_FILTER_BUDGET_MS);
  });

  // ─── Non-vacuity control ──────────────────────────────────────────────────

  test('control: a tag filter delayed past the budget is measured over it', async ({ page }) => {
    await openVault(page, vault.session);
    await page.route(
      (url) => url.pathname === '/api/v1/resources' && url.searchParams.has('filter[tag]'),
      async (route) => {
        await new Promise((r) => setTimeout(r, TAG_FILTER_BUDGET_MS + 100));
        await route.continue();
      },
    );
    const sample = await measureTagFilter(page, vault.sampleTags[0]);
    expect(sample.tagFilterMs).toBeGreaterThanOrEqual(TAG_FILTER_BUDGET_MS);
  });
});
