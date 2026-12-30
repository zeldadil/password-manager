/**
 * In-browser timing probes for the performance budgets (QA-002e, t_c02b7770).
 *
 * Every number the budgets assert is read from the page's own clock
 * (`performance.now()`, Resource Timing, DOM event timestamps), never from the
 * test runner's wall clock: the Playwright round trips between Node and the
 * browser would otherwise be part of what is measured.
 *
 * `installPerfProbe(page)` must run before the first navigation. It records, in
 * `window.__qaPerf`:
 *   - `submits`  — `performance.now()` of every form submit (start of an unlock);
 *   - `inputs`   — every `input` event on the vault search box, with its value;
 *   - `fetches`  — every `fetch()` call of the page (URL, call time);
 *   - `frames`   — a snapshot of the vault list after each DOM mutation batch,
 *                  stamped twice: when the mutation was observed (`dom`) and at
 *                  the next animation frame (`paint`, the frame that shows it).
 * Response timings come from `performance.getEntriesByType('resource')`: the app
 * and the API share one origin (vite preview proxy), so every entry carries the
 * full timings.
 */

import type { Page } from '@playwright/test';

export interface VaultFrame {
  /** `performance.now()` when the MutationObserver saw the change. */
  dom: number;
  /** `performance.now()` of the next animation frame (the frame that paints it); null until it ran. */
  paint: number | null;
  path: string;
  /** Rows of the vault table (`tr.vault-tr`). */
  rows: number;
  /** Text of the result counter (`.vault-count`), null when absent. */
  count: string | null;
  /** Folder / tag cells still showing "Loading…". */
  unresolved: number;
  /** The full-page "Loading resources…" state is shown. */
  pageLoading: boolean;
}

export interface ResourceEntry {
  name: string;
  startTime: number;
  responseEnd: number;
}

export interface PerfSnapshot {
  submits: number[];
  inputs: Array<{ t: number; value: string }>;
  /** Every `fetch()` call the page made: absolute URL and call time. */
  fetches: Array<{ url: string; t: number }>;
  frames: VaultFrame[];
  resources: ResourceEntry[];
}

/** Install the probe; call once per page, before `page.goto`. */
export async function installPerfProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Frame = {
      dom: number;
      paint: number | null;
      path: string;
      rows: number;
      count: string | null;
      unresolved: number;
      pageLoading: boolean;
    };
    const state = {
      submits: [] as number[],
      inputs: [] as Array<{ t: number; value: string }>,
      fetches: [] as Array<{ url: string; t: number }>,
      frames: [] as Frame[],
    };
    (window as unknown as { __qaPerf: typeof state }).__qaPerf = state;
    // Keep every Resource Timing entry (the default buffer holds 250).
    performance.setResourceTimingBufferSize?.(5000);

    // The moment the app *calls* fetch (apps/web/src/api/client.ts resolves
    // `globalThis.fetch` at call time, so this wrapper sees every API call).
    // Resource Timing's `startTime` is not a substitute: in WebKit it starts
    // after a Playwright route handler has run, so a delay injected there
    // (the search control below) would be invisible to it.
    const nativeFetch = window.fetch;
    window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      state.fetches.push({ url: new URL(url, location.href).href, t: performance.now() });
      return nativeFetch.call(this, input, init);
    };

    document.addEventListener('submit', () => state.submits.push(performance.now()), true);
    document.addEventListener(
      'input',
      (event) => {
        const target = event.target as HTMLInputElement | null;
        if (target?.id === 'vault-search-input') state.inputs.push({ t: performance.now(), value: target.value });
      },
      true,
    );

    let last = '';
    const snapshot = () => {
      const dom = performance.now();
      const count = document.querySelector('.vault-count');
      const unresolved = Array.from(document.querySelectorAll('.vault-unresolved-cell')).filter(
        (el) => el.textContent === 'Loading…',
      ).length;
      const frame: Frame = {
        dom,
        paint: null,
        path: location.pathname,
        rows: document.querySelectorAll('tr.vault-tr').length,
        count: count ? count.textContent : null,
        unresolved,
        pageLoading: document.querySelector('.vault-loading') !== null,
      };
      const key = `${frame.path}|${frame.rows}|${frame.count}|${frame.unresolved}|${frame.pageLoading}`;
      if (key === last) return;
      last = key;
      state.frames.push(frame);
      requestAnimationFrame(() => {
        frame.paint = performance.now();
      });
    };
    const start = () => {
      new MutationObserver(snapshot).observe(document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true,
      });
      snapshot();
    };
    if (document.documentElement) start();
    else document.addEventListener('DOMContentLoaded', start);
  });
}

/** Read the probe state plus the Resource Timing entries. */
export async function readPerf(page: Page): Promise<PerfSnapshot> {
  return page.evaluate(() => {
    const state = (window as unknown as { __qaPerf: Omit<PerfSnapshot, 'resources'> }).__qaPerf;
    const resources = performance.getEntriesByType('resource').map((e) => {
      const r = e as PerformanceResourceTiming;
      return { name: r.name, startTime: r.startTime, responseEnd: r.responseEnd };
    });
    return { ...JSON.parse(JSON.stringify(state)), resources };
  });
}

export const round = (n: number): number => Math.round(n * 10) / 10;

/** Last element, or undefined for an empty array. */
export function lastOf<T>(values: readonly T[]): T | undefined {
  return values[values.length - 1];
}

export function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
