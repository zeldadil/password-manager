/**
 * Browser-level axe-core harness for the E2E web suite (QA-002d, t_0c22d797).
 *
 * Why this exists: the FE-001k sweep (apps/web/src/a11y/routes.a11y.test.tsx) runs in
 * jsdom, which has no layout engine and no canvas, so it disables `color-contrast`
 * (WCAG 1.4.3) and `target-size` (WCAG 2.5.8) by name. This harness grades the
 * production build in a real engine, where both rules can decide.
 *
 * Rule set = axe's default set, nothing disabled, plus `target-size` switched on.
 * Measured on axe-core 4.14.1: `target-size` is NOT part of the default run (it is
 * absent from every result bucket unless enabled), so "the
 * default set" alone would not grade WCAG 2.5.8 at all. `assertRuleSetComplete`
 * checks every rule axe enables by default actually ran, so a later
 * `disableRules(...)` or `withRules(...)` turns the suite red instead of shrinking it.
 *
 * A route is clean when:
 *   - violations == []
 *   - incomplete == []   ("axe could not decide" is not a pass)
 *   - `color-contrast` and `target-size` are in `passes` with at least one node each
 *     (vacuity guard: a rule that graded nothing proves nothing)
 *
 * Geometry: the app shell is a fixed-height layout whose <main> scrolls. axe reports
 * `color-contrast` as incomplete ("partially obscured") for text clipped by a scroll
 * container (measured on the resource form at 1280x720). `fitViewportToContent`
 * grows the viewport until no scroll container clips content, so every element is
 * rendered and graded; colours and target geometry do not depend on viewport height
 * here (no height media queries in apps/web).
 */

import AxeBuilder from '@axe-core/playwright';
import type { Page, TestInfo } from '@playwright/test';
import { expect } from '@playwright/test';

// axe-core is a dependency of @axe-core/playwright, not of the repo root: derive the
// result types from the builder instead of importing 'axe-core' directly.
type AxeResults = Awaited<ReturnType<AxeBuilder['analyze']>>;
type Result = AxeResults['violations'][number];

/** The two rules jsdom cannot evaluate, which this harness exists to grade. */
export const BROWSER_ONLY_RULES = ['color-contrast', 'target-size'] as const;

/** Page-structure rules every screen of this app satisfies (same list as FE-001k, minus jsdom-only quirks). */
export const REQUIRED_PASSES = [
  'document-title',
  'html-has-lang',
  'html-lang-valid',
  'landmark-one-main',
  'page-has-heading-one',
  'region',
  ...BROWSER_ONLY_RULES,
] as const;

/** A run that graded fewer rules than this did not really run. */
export const MIN_GRADED_RULES = 20;

export const A11Y_VIEWPORT_WIDTH = 1280;

/** The single builder every grading call uses: default rule set + target-size. */
export function axeBuilder(page: Page): AxeBuilder {
  return new AxeBuilder({ page }).options({ rules: { 'target-size': { enabled: true } } });
}

/** Grow the viewport so no scroll container clips content (see header). */
export async function fitViewportToContent(page: Page): Promise<number> {
  const needed = await page.evaluate(() => {
    let bottom = document.documentElement.scrollHeight;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const style = getComputedStyle(el);
      if (!/(auto|scroll|hidden)/.test(style.overflowY)) continue;
      if (el.scrollHeight <= el.clientHeight + 1) continue;
      const rect = el.getBoundingClientRect();
      bottom = Math.max(bottom, rect.top + window.scrollY + el.scrollHeight + 16);
    }
    return Math.ceil(bottom);
  });
  const height = Math.max(720, needed);
  await page.setViewportSize({ width: A11Y_VIEWPORT_WIDTH, height });
  // Rendering settles after a resize (layout + paint) before axe samples colours.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return height;
}

export interface RouteRecord {
  engine: string;
  theme: 'dark' | 'light';
  route: string;
  resolved: string;
  state: string;
  viewportHeight: number;
  violations: number;
  incomplete: number;
  passes: number;
  colorContrastNodes: number;
  targetSizeNodes: number;
  violationIds: string[];
  incompleteIds: string[];
  /** Rule ids reported by each deliberate mutation (must not be empty). */
  mutations: Record<string, string[]>;
}

function ids(list: Result[]): string[] {
  return list.map((r) => r.id);
}

function nodesOf(results: AxeResults, rule: string): number {
  return results.passes.find((r) => r.id === rule)?.nodes.length ?? 0;
}

/** One line per finding, for expect() messages. */
export function formatFindings(list: Result[]): string {
  return list
    .map((r) => `- [${r.impact ?? 'n/a'}] ${r.id}: ${r.help} — ${r.nodes.map((n) => n.target.join(' ')).join(', ')}`)
    .join('\n');
}

/**
 * Every rule axe enables by default must appear in the results (any bucket), plus
 * target-size. Reads the rule registry of the axe instance AxeBuilder injected.
 */
async function assertRuleSetComplete(page: Page, results: AxeResults): Promise<void> {
  // axe's default run = rules with `enabled !== false` that are not tagged
  // `experimental` (axe skips experimental rules unless asked for them by id/tag).
  const enabledByDefault = await page.evaluate(() => {
    type Rule = { id: string; enabled: boolean; tags: string[] };
    const audit = (window as unknown as { axe?: { _audit?: { rules: Rule[] } } }).axe?._audit;
    return audit
      ? audit.rules.filter((r) => r.enabled !== false && !r.tags.includes('experimental')).map((r) => r.id)
      : null;
  });
  expect(enabledByDefault, 'axe registry not readable in the page').not.toBeNull();
  const graded = new Set(
    [...results.passes, ...results.violations, ...results.incomplete, ...results.inapplicable].map((r) => r.id),
  );
  const expected = [...(enabledByDefault ?? []), 'target-size'];
  const missing = expected.filter((id) => !graded.has(id));
  expect(missing, `rules enabled by default that did not run: ${missing.join(', ')}`).toEqual([]);
  expect(enabledByDefault, 'color-contrast must be enabled by default').toContain('color-contrast');
}

/** Pure verdict on one result set; throws (via expect) on the first failed condition. */
export function assertClean(results: AxeResults, where: string): void {
  expect(formatFindings(results.violations), `axe violations on ${where}`).toBe('');
  expect(formatFindings(results.incomplete), `axe incomplete on ${where}`).toBe('');
  const graded = ids(results.passes);
  expect(graded.length, `graded rule count on ${where}`).toBeGreaterThanOrEqual(MIN_GRADED_RULES);
  for (const rule of REQUIRED_PASSES) expect(graded, `${rule} not in passes on ${where}`).toContain(rule);
  for (const rule of BROWSER_ONLY_RULES) {
    expect(nodesOf(results, rule), `${rule} graded no node on ${where}`).toBeGreaterThan(0);
  }
}

// ─── Deliberate mutations (criterion 3) ─────────────────────────────────────

export interface Mutation {
  name: string;
  /** Rule the mutation must make fail. */
  rule: (typeof BROWSER_ONLY_RULES)[number];
  apply: (page: Page) => Promise<void>;
  undo: (page: Page) => Promise<void>;
}

/**
 * M-contrast: the app's own text token is set to a colour close to the page
 * background — real elements styled by the real stylesheet must then fail
 * `color-contrast` (≈1.4:1 in dark mode, ≈1.5:1 in light mode).
 */
export const contrastMutation: Mutation = {
  name: 'theme token --foreground set near the background',
  rule: 'color-contrast',
  apply: async (page) => {
    await page.evaluate(() => {
      const style = document.createElement('style');
      style.id = 'qa-mutation-contrast';
      style.textContent =
        ":root { --foreground: #30363d !important; } :root[data-theme='light'] { --foreground: #e6e8eb !important; }";
      document.head.append(style);
    });
  },
  undo: async (page) => {
    await page.evaluate(() => document.getElementById('qa-mutation-contrast')?.remove());
  },
};

/**
 * M-target: two adjacent 12x12 px named buttons inside <main> — undersized
 * (< 24x24) with an offset to the neighbour below 24 px, so the WCAG 2.5.8
 * spacing exception cannot apply.
 */
export const targetMutation: Mutation = {
  name: 'two adjacent 12x12 px buttons in <main>',
  rule: 'target-size',
  apply: async (page) => {
    await page.evaluate(() => {
      const main = document.querySelector('main');
      if (!main) throw new Error('no <main> to mutate');
      const box = document.createElement('div');
      box.id = 'qa-mutation-target';
      box.style.cssText = 'display:flex;gap:2px;padding:4px';
      for (const label of ['QA mutation A', 'QA mutation B']) {
        const b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('aria-label', label);
        b.style.cssText = 'width:12px;height:12px;min-width:0;min-height:0;padding:0;border:0;margin:0';
        box.append(b);
      }
      main.prepend(box);
    });
  },
  undo: async (page) => {
    await page.evaluate(() => document.getElementById('qa-mutation-target')?.remove());
  },
};

export const MUTATIONS: readonly Mutation[] = [contrastMutation, targetMutation];

/**
 * Grade the current page: fit the viewport, run axe, check the rule set ran in full,
 * then run each deliberate mutation through the SAME builder and assert it fails
 * with the expected rule. Records the per-route counters for the evidence.
 */
export async function gradeRoute(
  page: Page,
  info: TestInfo,
  meta: { route: string; theme: 'dark' | 'light'; state?: string },
  records: RouteRecord[],
): Promise<RouteRecord> {
  const viewportHeight = await fitViewportToContent(page);
  const resolved = new URL(page.url()).pathname;
  const where = `${meta.route} [${meta.theme}${meta.state ? `, ${meta.state}` : ''}] on ${info.project.name}`;
  const results = await axeBuilder(page).analyze();

  const record: RouteRecord = {
    engine: info.project.name,
    theme: meta.theme,
    route: meta.route,
    resolved,
    state: meta.state ?? 'page',
    viewportHeight,
    violations: results.violations.length,
    incomplete: results.incomplete.length,
    passes: results.passes.length,
    colorContrastNodes: nodesOf(results, 'color-contrast'),
    targetSizeNodes: nodesOf(results, 'target-size'),
    violationIds: ids(results.violations),
    incompleteIds: ids(results.incomplete),
    mutations: {},
  };

  for (const m of MUTATIONS) {
    await m.apply(page);
    try {
      const mutated = await axeBuilder(page).analyze();
      record.mutations[m.rule] = ids(mutated.violations);
    } finally {
      await m.undo(page);
    }
  }
  records.push(record);
  // One greppable line per route in the run log (CI keeps it).
  console.log(
    `A11Y ${record.engine} ${record.theme} ${record.route} -> ${record.resolved} (${record.state}) ` +
      `violations=${record.violations} incomplete=${record.incomplete} passes=${record.passes} ` +
      `color-contrast.nodes=${record.colorContrastNodes} target-size.nodes=${record.targetSizeNodes} ` +
      `mutation[color-contrast]=${record.mutations['color-contrast']?.join('+') || 'NONE'} ` +
      `mutation[target-size]=${record.mutations['target-size']?.join('+') || 'NONE'}`,
  );

  // Verdicts after recording, so a failing route still leaves its counters in the log.
  await assertRuleSetComplete(page, results);
  assertClean(results, where);
  for (const m of MUTATIONS) {
    expect(record.mutations[m.rule], `mutation "${m.name}" did not fail ${m.rule} on ${where}`).toContain(m.rule);
  }
  return record;
}

/** Attach the per-route counters to the test (JSON) — lands in the HTML/JSON report. */
export async function attachRecords(info: TestInfo, records: RouteRecord[]): Promise<void> {
  await info.attach('a11y-routes.json', {
    body: JSON.stringify(records, null, 2),
    contentType: 'application/json',
  });
}
