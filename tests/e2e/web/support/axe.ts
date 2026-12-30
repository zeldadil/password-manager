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
  /** Pinned known violations seen on this state (`rule@target (card)`). */
  knownViolations: string[];
  /** Rule ids reported by each deliberate mutation (must not be empty). */
  mutations: Record<string, string[]>;
}

function ids(list: Result[]): string[] {
  return list.map((r) => r.id);
}

function nodesOf(results: AxeResults, rule: string): number {
  return results.passes.find((r) => r.id === rule)?.nodes.length ?? 0;
}

// ─── Known violations (pinned defects) ──────────────────────────────────────

/**
 * A real violation that is reported to its owner and still open. Like a
 * `test.fail()` pin, it is not a waiver: the rule keeps running on every node, the
 * pinned node is still reported in the log (`known=`), and the entry REQUIRES the
 * finding to be present wherever its target exists. When the defect is fixed the
 * spec turns red until the entry is removed. Never add an entry to make a run green
 * without a card that owns the defect.
 */
export interface KnownViolation {
  card: string;
  engine: string;
  theme: 'dark' | 'light';
  rule: string;
  /** CSS selector of the offending element, as axe reports it in `target`. */
  target: string;
  why: string;
}

export const KNOWN_VIOLATIONS: readonly KnownViolation[] = [
  {
    card: 't_2a31a1f1',
    engine: 'web-webkit',
    theme: 'dark',
    rule: 'color-contrast',
    target: '.app-header__theme-toggle',
    why: 'header theme toggle has no CSS rule; WebKit draws its default dark-scheme button below 4.5:1',
  },
  {
    card: 't_2a31a1f1',
    engine: 'web-webkit',
    theme: 'dark',
    rule: 'color-contrast',
    target: '.generator-actions > button:nth-child(1)',
    why: 'generator "Regenerate" button has no CSS rule; WebKit default dark-scheme button is #ffffff on #c0c0c0 (1.81:1, CI run 52781759310)',
  },
];

function knownFor(engine: string, theme: 'dark' | 'light'): KnownViolation[] {
  return KNOWN_VIOLATIONS.filter((k) => k.engine === engine && k.theme === theme);
}

/** Splits violations into pinned (known) nodes and everything else. */
function splitKnown(violations: Result[], known: KnownViolation[]): { unexpected: Result[]; pinned: KnownViolation[] } {
  const pinned = new Set<KnownViolation>();
  const unexpected: Result[] = [];
  for (const v of violations) {
    const nodes = v.nodes.filter((n) => {
      const hit = known.find((k) => k.rule === v.id && n.target.join(' ') === k.target);
      if (hit) pinned.add(hit);
      return !hit;
    });
    if (nodes.length > 0) unexpected.push({ ...v, nodes });
  }
  return { unexpected, pinned: [...pinned] };
}

/** One line per node, with axe's failure summary (e.g. the measured contrast ratio). */
export function formatFindings(list: Result[]): string {
  return list
    .flatMap((r) =>
      r.nodes.map(
        (n) =>
          `- [${r.impact ?? 'n/a'}] ${r.id}: ${n.target.join(' ')} — ${(n.failureSummary ?? r.help).replace(/\s+/g, ' ').slice(0, 300)}`,
      ),
    )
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
  expect.soft(enabledByDefault, 'axe registry not readable in the page').not.toBeNull();
  const graded = new Set(
    [...results.passes, ...results.violations, ...results.incomplete, ...results.inapplicable].map((r) => r.id),
  );
  const expected = [...(enabledByDefault ?? []), 'target-size'];
  const missing = expected.filter((id) => !graded.has(id));
  expect.soft(missing, `rules enabled by default that did not run: ${missing.join(', ')}`).toEqual([]);
  expect.soft(enabledByDefault, 'color-contrast must be enabled by default').toContain('color-contrast');
}

/** Verdict on one result set (soft: every failed condition of every state is reported). */
export function assertClean(results: AxeResults, where: string): void {
  expect.soft(formatFindings(results.violations), `axe violations on ${where}`).toBe('');
  expect.soft(formatFindings(results.incomplete), `axe incomplete on ${where}`).toBe('');
  const graded = ids(results.passes);
  expect.soft(graded.length, `graded rule count on ${where}`).toBeGreaterThanOrEqual(MIN_GRADED_RULES);
  for (const rule of REQUIRED_PASSES) expect.soft(graded, `${rule} not in passes on ${where}`).toContain(rule);
  for (const rule of BROWSER_ONLY_RULES) {
    expect.soft(nodesOf(results, rule), `${rule} graded no node on ${where}`).toBeGreaterThan(0);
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
 *
 * The rule is added as a constructed stylesheet (`adoptedStyleSheets`, CSSOM),
 * not an inline `<style>` element: the served CSP (`style-src 'self'`, SEC-001
 * V3, t_8e08359a) blocks inline `<style>`, which would make the mutation a no-op.
 */
export const contrastMutation: Mutation = {
  name: 'theme token --foreground set near the background',
  rule: 'color-contrast',
  apply: async (page) => {
    await page.evaluate(() => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(
        ":root { --foreground: #30363d !important; } :root[data-theme='light'] { --foreground: #e6e8eb !important; }",
      );
      (window as unknown as { __qaMutationContrast?: CSSStyleSheet }).__qaMutationContrast = sheet;
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    });
  },
  undo: async (page) => {
    await page.evaluate(() => {
      const w = window as unknown as { __qaMutationContrast?: CSSStyleSheet };
      const sheet = w.__qaMutationContrast;
      if (!sheet) return;
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
      delete w.__qaMutationContrast;
    });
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
  const known = knownFor(info.project.name, meta.theme);
  const { unexpected, pinned } = splitKnown(results.violations, known);
  // A pin applies where its target is on the page; there the finding must be present.
  const applicable: KnownViolation[] = [];
  for (const k of known) if ((await page.locator(k.target).count()) > 0) applicable.push(k);

  const record: RouteRecord = {
    engine: info.project.name,
    theme: meta.theme,
    route: meta.route,
    resolved,
    state: meta.state ?? 'page',
    viewportHeight,
    violations: unexpected.length,
    incomplete: results.incomplete.length,
    passes: results.passes.length,
    colorContrastNodes: nodesOf(results, 'color-contrast'),
    targetSizeNodes: nodesOf(results, 'target-size'),
    violationIds: ids(unexpected),
    incompleteIds: ids(results.incomplete),
    knownViolations: pinned.map((k) => `${k.rule}@${k.target} (${k.card})`),
    mutations: {},
  };

  for (const m of MUTATIONS) {
    await m.apply(page);
    try {
      const mutated = await axeBuilder(page).analyze();
      // Pinned nodes are removed first, so a known violation cannot make a mutation "fail".
      record.mutations[m.rule] = ids(splitKnown(mutated.violations, known).unexpected);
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
      `known=${record.knownViolations.length ? record.knownViolations.join(',') : 0} ` +
      `mutation[color-contrast]=${record.mutations['color-contrast']?.join('+') || 'NONE'} ` +
      `mutation[target-size]=${record.mutations['target-size']?.join('+') || 'NONE'}`,
  );

  // Verdicts after recording (all soft), so every state leaves its counters in the log.
  await assertRuleSetComplete(page, results);
  assertClean({ ...results, violations: unexpected }, where);
  for (const k of applicable) {
    expect
      .soft(pinned, `known violation ${k.rule}@${k.target} (${k.card}) no longer reported on ${where}: defect fixed? remove its KNOWN_VIOLATIONS entry`)
      .toContain(k);
  }
  for (const m of MUTATIONS) {
    expect.soft(record.mutations[m.rule], `mutation "${m.name}" did not fail ${m.rule} on ${where}`).toContain(m.rule);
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
