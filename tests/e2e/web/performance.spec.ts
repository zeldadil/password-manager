/**
 * QA-002e (t_c02b7770) — performance budgets, asserted in the browser.
 *
 *   1. Vault load: 100 resources listed < 2 s.
 *   2. Search: the vault answers a search < 100 ms after the debounce fires.
 *
 * Both budgets are plain `expect` assertions: a run over budget fails the CI `e2e`
 * job on every engine (web-chromium, web-firefox, web-webkit). Nothing here is an
 * informative-only measurement.
 *
 * What is measured — and what is deliberately not
 * ------------------------------------------------
 * Every number is read from the page's own clock (support/perf.ts): the app's
 * `fetch()` calls and Resource Timing for the requests, DOM event timestamps for
 * the keystrokes, and the animation frame after the DOM mutation for "shown on
 * screen". The test runner's wall clock is never used, so Playwright's
 * Node↔browser round trips are not part of any budget.
 *
 * Vault load starts at the end of the `POST /auth/unlock` response and ends at
 * the first painted frame where all 100 seeded rows are listed with their
 * folder and tag names resolved (no "Loading…" cell left). It therefore covers
 * the local unwrap of the vault key, the route change, `GET /api/v1/resources`
 * (+ folders and tags) and the render. It excludes the unlock itself — the
 * Argon2id derivation (~0.3–0.6 s per engine, #387 on t_b37ce45a) and the
 * prelogin/unlock round trips — which are recorded per sample (`derivationMs`,
 * `unlockRttMs`) but are a different operation with its own budget (ADR-009
 * #937). Folding them in would measure the 2 s budget on the wrong operation.
 *
 * The search budget starts when the app calls `fetch()` for the debounced term
 * (the debounce has fired) and ends at the painted frame that shows the matching
 * rows and count. The debounce window itself (last keystroke → that call) is
 * measured and recorded (`debounceWindowMs`), not asserted: architect decided on
 * t_c02b7770 (option A) that "search debounce < 100 ms" bounds the answer after the
 * debounce fires, and that the 300 ms window is a UX setting with no budget (README).
 *
 * Sampling and margin (README "Performance budgets" has the dispersion table)
 * ----------------------------------------------------------------------------
 * Each test takes SAMPLES independent measurements. Vault load asserts every
 * sample (the worst one, ~8× margin on CI). Search asserts the median of the
 * samples against the budget, plus a per-sample ceiling (see the constants).
 * Every assertion message carries all samples. One `QA-PERF {...}` line per test
 * goes to stdout and a JSON attachment to the report, so the CI log keeps the
 * numbers of every run.
 *
 * Non-vacuity: two control tests inject a delay above each budget (page.route)
 * and require the same measurement to exceed it — a probe that cannot see the
 * network would keep the budget tests green for the wrong reason.
 *
 * Data: one synthetic account per test and 100 synthetic resources seeded
 * through the API (AR-2/AR-4: support/synthetic.ts, never a real vault).
 */

import type { Page, TestInfo } from '@playwright/test';
import { test, expect, DERIVATION_TIMEOUT_MS } from './support/fixtures';
import type { SeedSession } from './support/api';
import * as seedApi from './support/api';
import { installPerfProbe, lastOf, median, readPerf, round, type PerfSnapshot } from './support/perf';
import { syntheticAccount, syntheticLogin, syntheticName, syntheticUri, uniqueSuffix } from './support/synthetic';

/** AC1: the vault of VAULT_SIZE resources is listed in under this — every sample. */
const VAULT_LOAD_BUDGET_MS = 2_000;
/** AC2: once the debounce fires, the matching rows are shown in under this — median of the samples. */
const SEARCH_BUDGET_MS = 100;
/**
 * No single search sample may exceed this. One CI Chromium sample took 223.7 ms
 * among 9–27 ms neighbours (run 52808302679); an every-sample 100 ms bound would
 * fail on such one-off stalls, the median absorbs them, and this ceiling still
 * fails a stall an order of magnitude above the budget.
 */
const SEARCH_SAMPLE_CEILING_MS = 1_000;
const VAULT_SIZE = 100;
const SAMPLES = 5;
/** Keystroke interval for the search bursts: well under the app's debounce, so a burst is one search. */
const TYPING_DELAY_MS = 40;
/** How long a sample may wait for its end condition before it is reported as never reached. */
const SAMPLE_TIMEOUT_MS = 15_000;

interface SeededVault {
  session: SeedSession;
  /** Search groups: term → number of resources whose name contains it. */
  groups: Array<{ term: string; size: number }>;
}

/**
 * 100 synthetic resources through the API: 3 folders and 4 tags spread over
 * them (so the folder/tag name lookups are part of the load), and SAMPLES search
 * groups of 2–5 resources (one per search sample), every term run-unique.
 */
async function seedVault(): Promise<SeededVault> {
  const session = await seedApi.unlockAccount(await seedApi.registerAccount(syntheticAccount()));
  const folders = await Promise.all(
    [0, 1, 2].map((i) => seedApi.createFolder(session, { name: syntheticName(`perf-folder${i}`) })),
  );
  const tags = await Promise.all(
    [0, 1, 2, 3].map((i) => seedApi.createTag(session, { name: syntheticName(`perf-tag${i}`) })),
  );
  // One group per search sample, so no sample is answered from the query cache of an earlier one.
  const groups = Array.from({ length: SAMPLES }, (_, i) => ({ term: `q${uniqueSuffix(4)}`, size: 2 + (i % 4) }));
  const names: string[] = [];
  for (const g of groups) for (let i = 0; i < g.size; i++) names.push(syntheticName(`${g.term}-${i}`));
  while (names.length < VAULT_SIZE) names.push(syntheticName(`perf-${names.length}`));

  for (let start = 0; start < names.length; start += 10) {
    await Promise.all(
      names.slice(start, start + 10).map((name, j) => {
        const i = start + j;
        return seedApi.createResource(session, {
          name,
          username: syntheticLogin(),
          uri: i % 4 === 0 ? null : syntheticUri(),
          folderId: i % 3 === 0 ? folders[i % folders.length].id : null,
          tagIds: i % 5 === 0 ? [tags[i % tags.length].id] : i % 7 === 0 ? [tags[0].id, tags[1].id] : [],
        });
      }),
    );
  }
  const listed = await seedApi.listResources(session, `per_page=${VAULT_SIZE}`);
  expect(listed, 'seeded vault size, read back through the API').toHaveLength(VAULT_SIZE);
  return { session, groups };
}

function report(testInfo: TestInfo, name: string, data: unknown): Promise<void> {
  // One grep-able line per test in the CI log, and the same JSON in the report.
  console.log(`QA-PERF ${JSON.stringify({ test: name, project: testInfo.project.name, ...(data as object) })}`);
  return testInfo.attach(`${name}.json`, { body: JSON.stringify(data, null, 2), contentType: 'application/json' });
}

type Frame = PerfSnapshot['frames'][number];

/**
 * Wait until a painted frame satisfies `predicate` (the frame's `paint` stamp is
 * written on the next animation frame). On timeout the error names the last
 * frames the page showed, so a failure says what the vault displayed instead.
 */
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
      throw new Error(
        `timed out after ${SAMPLE_TIMEOUT_MS} ms waiting for ${what}; last frames: ${JSON.stringify(tail)}`,
      );
    }
    await page.waitForTimeout(50);
  }
}

// ─── Vault load ─────────────────────────────────────────────────────────────

interface VaultLoadSample {
  derivationMs: number;
  unlockRttMs: number;
  vaultLoadMs: number;
}

const isFullList = (f: PerfSnapshot['frames'][number]) =>
  f.path === '/vault' &&
  !f.pageLoading &&
  f.rows === VAULT_SIZE &&
  f.count === `${VAULT_SIZE} resources` &&
  f.unresolved === 0;

/** One unlock through the UI on a fresh document; returns the in-page timings. */
async function measureVaultLoad(page: Page, session: SeedSession): Promise<VaultLoadSample> {
  await page.goto('/login');
  await page.locator('#email').fill(session.account.email);
  await page.locator('#masterPassword').fill(session.account.masterPassword);
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/vault$/, { timeout: DERIVATION_TIMEOUT_MS });

  const perf = await waitForFrame(page, isFullList, `the vault listing all ${VAULT_SIZE} seeded resources`);
  const submit = lastOf(perf.submits);
  const unlock = lastOf(perf.resources.filter((r) => new URL(r.name).pathname === '/auth/unlock'));
  const shown = perf.frames.find((f) => isFullList(f) && f.paint !== null);
  expect(submit, 'submit timestamp recorded').toBeDefined();
  expect(unlock, 'POST /auth/unlock seen in Resource Timing').toBeDefined();
  expect(shown, 'full-list frame recorded').toBeDefined();
  return {
    derivationMs: round(unlock!.startTime - submit!),
    unlockRttMs: round(unlock!.responseEnd - unlock!.startTime),
    vaultLoadMs: round(shown!.paint! - unlock!.responseEnd),
  };
}

// ─── Search ─────────────────────────────────────────────────────────────────

interface SearchSample {
  term: string;
  /** Search requests sent while the burst was typed and settled (1 = debounced). */
  requests: number;
  /** Last keystroke → debounced fetch() call. Recorded only, no budget (option A, README). */
  debounceWindowMs: number;
  /** Debounced fetch() call → matching rows painted. The AC2 budget. */
  searchMs: number;
  /** Debounced fetch() call → response complete (Resource Timing; -1 if not found). Recorded only. */
  responseMs: number;
  /** Last keystroke → matching rows painted. */
  totalMs: number;
}

const isSearchPath = (name: string, term: string) => {
  const url = new URL(name);
  return url.pathname === '/api/v1/resources' && url.searchParams.get('filter[search]') === term;
};

/** Type `term` as one fast burst into the (empty) search box; returns the in-page timings. */
async function measureSearch(page: Page, term: string, size: number): Promise<SearchSample> {
  const box = page.getByRole('searchbox', { name: 'Search' });
  await expect(box).toHaveValue('');
  const before = await readPerf(page);
  const t0 = before.inputs.length;
  await box.click();
  await page.keyboard.type(term, { delay: TYPING_DELAY_MS });

  const expectedCount = `${size} resource${size === 1 ? '' : 's'} matching “${term}”`;
  const matches = (f: PerfSnapshot['frames'][number]) => f.rows === size && f.count === expectedCount;
  const perf = await waitForFrame(page, matches, `search “${term}” showing ${expectedCount}`);
  const typed = perf.inputs.slice(t0);
  const first = typed[0];
  const lastKey = lastOf(typed);
  expect(lastKey?.value, 'last input event carries the full term').toBe(term);
  // Every search call (any term) the app made since the burst began.
  const searchCalls = perf.fetches.filter((r) => r.t >= first.t && new URL(r.url).searchParams.has('filter[search]'));
  const request = searchCalls.find((r) => isSearchPath(r.url, term) && r.t >= lastKey!.t);
  expect(request, `GET /api/v1/resources?filter[search]=${term} called after the last keystroke`).toBeDefined();
  const shown = perf.frames.find((f) => f.dom >= request!.t && matches(f) && f.paint !== null);
  expect(shown, 'matching frame recorded after the request').toBeDefined();
  // Where the time went (recorded, not asserted): response complete vs render.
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

/** The vault list has settled: a plain "N resources" count, no full-page loading state. */
const SETTLED_COUNT = /^\d+ resources?$/;

async function clearSearch(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(page.locator('.vault-count')).toHaveText(SETTLED_COUNT, { timeout: SAMPLE_TIMEOUT_MS });
}

/**
 * Unlock through the UI and wait for the vault list to settle. The search budget
 * does not depend on how many rows the unfiltered list shows (the search is
 * answered by the API and every group is smaller than one page), so it waits for
 * a settled list, not for all VAULT_SIZE rows.
 */
async function openVault(page: Page, session: SeedSession): Promise<void> {
  await installPerfProbe(page);
  await page.goto('/login');
  await page.locator('#email').fill(session.account.email);
  await page.locator('#masterPassword').fill(session.account.masterPassword);
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/vault$/, { timeout: DERIVATION_TIMEOUT_MS });
  await expect(page.locator('.vault-count')).toHaveText(SETTLED_COUNT, { timeout: SAMPLE_TIMEOUT_MS });
}

// ─── Budgets ────────────────────────────────────────────────────────────────

test.describe('performance budgets (QA-002e)', () => {
  // Seeding (100 resources) + SAMPLES unlocks with Argon2id in the browser.
  test.describe.configure({ timeout: 300_000 });

  test(`vault load: ${VAULT_SIZE} resources listed < ${VAULT_LOAD_BUDGET_MS} ms after the unlock response`, async ({
    page,
  }, testInfo) => {
    const { session } = await test.step(`seed ${VAULT_SIZE} synthetic resources through the API`, seedVault);
    await installPerfProbe(page);
    const samples: VaultLoadSample[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      samples.push(
        await test.step(`sample ${i + 1}/${SAMPLES}: unlock in the UI, vault listed`, () =>
          measureVaultLoad(page, session)),
      );
    }
    await report(testInfo, 'vault-load', { budgetMs: VAULT_LOAD_BUDGET_MS, samples });
    for (const [i, s] of samples.entries()) {
      expect(
        s.vaultLoadMs,
        `vault load sample ${i + 1} over budget (all samples: ${JSON.stringify(samples)})`,
      ).toBeLessThan(VAULT_LOAD_BUDGET_MS);
    }
  });

  test(`search: matching rows shown < ${SEARCH_BUDGET_MS} ms after the debounce fires (${VAULT_SIZE} resources)`, async ({
    page,
  }, testInfo) => {
    const { session, groups } = await test.step(`seed ${VAULT_SIZE} synthetic resources through the API`, seedVault);
    await openVault(page, session);
    const samples: SearchSample[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const g = groups[i];
      samples.push(
        await test.step(`sample ${i + 1}/${SAMPLES}: type “${g.term}”`, () => measureSearch(page, g.term, g.size)),
      );
      await clearSearch(page);
    }
    await report(testInfo, 'search', {
      budgetMs: SEARCH_BUDGET_MS,
      ceilingMs: SEARCH_SAMPLE_CEILING_MS,
      typingDelayMs: TYPING_DELAY_MS,
      medianSearchMs: median(samples.map((s) => s.searchMs)),
      samples,
    });
    const all = `(all samples: ${JSON.stringify(samples)})`;
    for (const [i, s] of samples.entries()) {
      expect(s.requests, `sample ${i + 1}: a burst typed faster than the debounce sends one search`).toBe(1);
      expect(s.searchMs, `search sample ${i + 1} above the per-sample ceiling ${all}`).toBeLessThan(
        SEARCH_SAMPLE_CEILING_MS,
      );
    }
    expect(median(samples.map((s) => s.searchMs)), `median search time over budget ${all}`).toBeLessThan(
      SEARCH_BUDGET_MS,
    );
  });

  // ─── Non-vacuity controls ─────────────────────────────────────────────────

  test('control: a vault list delayed past the budget is measured over it', async ({ page }) => {
    const { session } = await seedVault();
    await installPerfProbe(page);
    await page.route(
      (url) => url.pathname === '/api/v1/resources',
      async (route) => {
        await new Promise((r) => setTimeout(r, VAULT_LOAD_BUDGET_MS + 200));
        await route.continue();
      },
    );
    const sample = await measureVaultLoad(page, session);
    expect(sample.vaultLoadMs).toBeGreaterThanOrEqual(VAULT_LOAD_BUDGET_MS);
  });

  test('control: a search answer delayed past the budget is measured over it', async ({ page }) => {
    const { session, groups } = await seedVault();
    await openVault(page, session);
    await page.route(
      (url) => url.pathname === '/api/v1/resources' && url.searchParams.has('filter[search]'),
      async (route) => {
        await new Promise((r) => setTimeout(r, SEARCH_BUDGET_MS + 50));
        await route.continue();
      },
    );
    const sample = await measureSearch(page, groups[0].term, groups[0].size);
    expect(sample.searchMs).toBeGreaterThanOrEqual(SEARCH_BUDGET_MS);
  });
});
