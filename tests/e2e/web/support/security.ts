/**
 * Observation helpers for the security E2E specs (QA-002b, t_ee1e9be0).
 *
 *   - `observePage`     — records everything a page can leak through: console
 *                          messages (text and serialised arguments), uncaught
 *                          errors, request URLs, and CSP violations.
 *   - `leakNeedles`     — the strings a leak check looks for: a secret in full and
 *                          every window of it, in each encoding a log line or a
 *                          URL would carry (hex, base64, base64url).
 *   - `pageSurface`     — the page's whole observable surface: serialised DOM
 *                          (attributes included), visible text, title, URL and
 *                          Web Storage.
 *   - `xssScan`         — DOM facts that only an executed or parsed injection can
 *                          produce (`on*` attributes, inline/foreign scripts,
 *                          `javascript:` URLs, elements carrying the payload marker).
 *
 * Every needle is synthetic, per-test material (support/synthetic.ts,
 * support/api.ts) valid only against the ephemeral E2E database. A failing
 * assertion names the needle by label, never prints its value.
 */

import { expect, type Page } from '@playwright/test';

// ─── Page observations ──────────────────────────────────────────────────────

export interface CspViolation {
  directive: string;
  blockedURI: string;
  disposition: string;
}

export interface PageObservations {
  /** `[type] text` of each console message, plus its serialised arguments. */
  console: Array<{ type: string; text: string }>;
  /** Uncaught exceptions and unhandled rejections in the page. */
  pageErrors: string[];
  /** Every request URL the page issued. */
  requestUrls: string[];
  /** `securitypolicyviolation` events, pushed from the page by a binding. */
  cspViolations: CspViolation[];
  /** Calls to `window.__xssHit(tag)`: an injected payload that executed. */
  xssHits: string[];
  /** Waits for the async serialisation of console arguments. */
  settle(): Promise<void>;
}

/**
 * Start observing `page`. Call BEFORE the first navigation: the bindings and the
 * init script must be installed before the app's own scripts run.
 */
export async function observePage(page: Page): Promise<PageObservations> {
  const pending: Array<Promise<unknown>> = [];
  const obs: PageObservations = {
    console: [],
    pageErrors: [],
    requestUrls: [],
    cspViolations: [],
    xssHits: [],
    settle: async () => {
      await Promise.allSettled(pending);
    },
  };

  page.on('console', (msg) => {
    obs.console.push({ type: msg.type(), text: msg.text() });
    // An object argument (an Error, a DTO) shows as "JSHandle@object" in text();
    // its serialised value is what would actually leak, so record it too.
    for (const arg of msg.args()) {
      pending.push(
        arg
          .evaluate((v) => {
            if (v instanceof Error) return `${v.name}: ${v.message}\n${v.stack ?? ''}`;
            try {
              return typeof v === 'string' ? v : JSON.stringify(v);
            } catch {
              return String(v);
            }
          })
          .then((text) => {
            if (typeof text === 'string') obs.console.push({ type: `${msg.type()}:arg`, text });
          })
          .catch(() => undefined),
      );
    }
  });
  page.on('pageerror', (err) => obs.pageErrors.push(`${err.name}: ${err.message}`));
  page.on('request', (req) => obs.requestUrls.push(req.url()));

  await page.exposeBinding('__xssHit', (_source, tag: unknown) => {
    obs.xssHits.push(String(tag));
  });
  await page.exposeBinding('__cspViolation', (_source, v: CspViolation) => {
    obs.cspViolations.push(v);
  });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      const report = (window as unknown as { __cspViolation?: (v: unknown) => void }).__cspViolation;
      report?.({ directive: e.effectiveDirective || e.violatedDirective, blockedURI: e.blockedURI, disposition: e.disposition });
    });
  });

  return obs;
}

// ─── Leak needles ───────────────────────────────────────────────────────────

export interface Needle {
  label: string;
  value: string;
}

/** Every `size`-character window of `text` (the whole text when shorter). */
export function windows(text: string, size: number): string[] {
  if (text.length <= size) return [text];
  const out: string[] = [];
  for (let i = 0; i + size <= text.length; i++) out.push(text.slice(i, i + size));
  return out;
}

/**
 * Needles for a byte secret (e.g. the vault key): hex, base64 and base64url, each
 * as 16-character windows so a truncated or partially printed value is caught.
 */
export function byteNeedles(label: string, bytes: Uint8Array): Needle[] {
  const buf = Buffer.from(bytes);
  const forms: Array<[string, string]> = [
    ['hex', buf.toString('hex')],
    ['base64', buf.toString('base64').replace(/=+$/, '')],
    ['base64url', buf.toString('base64url')],
  ];
  return forms.flatMap(([enc, text]) =>
    windows(text, 16).map((w, i) => ({ label: `${label} (${enc}, window ${i})`, value: w })),
  );
}

/**
 * Needles for a text secret (e.g. a resource password `test-secret-<hex>`): the
 * full value, and 12-character windows of its random part — the shared
 * `test-secret-` prefix is not secret and would match unrelated text.
 */
export function textNeedles(label: string, text: string): Needle[] {
  const random = text.replace(/^test-secret-/, '');
  return [
    { label: `${label} (full)`, value: text },
    ...windows(random, 12).map((w, i) => ({ label: `${label} (window ${i})`, value: w })),
  ];
}

/** Fail on the first needle found in `haystack`; the message names the label only. */
export function expectNoNeedle(where: string, haystack: string, needles: Needle[]): void {
  const found = needles.filter((n) => haystack.includes(n.value)).map((n) => n.label);
  expect(found, `${where} must not contain: ${found.slice(0, 5).join(', ')}`).toEqual([]);
}

// ─── Page surface ───────────────────────────────────────────────────────────

/** Serialised DOM + visible text + title + URL + Web Storage of the page. */
export async function pageSurface(page: Page): Promise<string> {
  return page.evaluate(() => {
    const dump = (s: Storage) => Array.from({ length: s.length }, (_, i) => `${s.key(i)}=${s.getItem(s.key(i) ?? '')}`);
    return [
      document.documentElement.outerHTML,
      document.body.innerText,
      document.title,
      window.location.href,
      ...dump(window.localStorage),
      ...dump(window.sessionStorage),
    ].join('\n');
  });
}

/** Web Storage contents and IndexedDB database names (SEC-001: no vault data persisted). */
export async function persistentStorage(page: Page): Promise<{ webStorage: string[]; indexedDbNames: string[] }> {
  return page.evaluate(async () => {
    const dump = (s: Storage) => Array.from({ length: s.length }, (_, i) => `${s.key(i)}=${s.getItem(s.key(i) ?? '')}`);
    let names: string[] = [];
    try {
      const dbs = await indexedDB.databases();
      names = dbs.map((d) => d.name ?? '');
    } catch {
      names = [];
    }
    return { webStorage: [...dump(window.localStorage), ...dump(window.sessionStorage)], indexedDbNames: names };
  });
}

/**
 * Technical-trace markers that must never reach a user-facing message: exception
 * class names, stack frames, the crypto module's internal error texts, and
 * unrendered objects.
 */
export const TECHNICAL_TRACE =
  /OperationError|DOMException|TypeError|SyntaxError|RangeError|InvalidCharacterError|decryption failed|pm-v1:|\bat \S+ \(|\.js:\d+:\d+|\[object Object\]|undefined|NaN/;

// ─── XSS scan ───────────────────────────────────────────────────────────────

export interface XssScan {
  /** `tag[attr]` for every element carrying an `on*` attribute. */
  handlerAttributes: string[];
  /** Inline scripts, or scripts loaded from another origin. */
  foreignScripts: string[];
  /** href/src/action/formaction/xlink:href values starting with `javascript:`. */
  javascriptUrls: string[];
  /** Elements carrying the `data-xss` marker every payload tag has: a parsed payload. */
  markerElements: string[];
  /** iframe/object/embed/base/meta-refresh elements (none on any app screen). */
  dangerousElements: string[];
}

export async function xssScan(page: Page): Promise<XssScan> {
  return page.evaluate(() => {
    const all = Array.from(document.querySelectorAll('*'));
    const handlerAttributes: string[] = [];
    const javascriptUrls: string[] = [];
    for (const el of all) {
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on')) handlerAttributes.push(`${el.tagName.toLowerCase()}[${name}]`);
        if (['href', 'src', 'action', 'formaction', 'xlink:href'].includes(name) && /^\s*javascript:/i.test(attr.value)) {
          javascriptUrls.push(`${el.tagName.toLowerCase()}[${name}]`);
        }
      }
    }
    const foreignScripts = Array.from(document.scripts)
      .filter((s) => !s.src || new URL(s.src, location.href).origin !== location.origin)
      .map((s) => (s.src ? `src=${s.src}` : `inline(${(s.textContent ?? '').length} chars)`));
    const markerElements = Array.from(document.querySelectorAll('[data-xss]')).map((el) => el.tagName.toLowerCase());
    const dangerousElements = Array.from(
      document.querySelectorAll('iframe, object, embed, base, meta[http-equiv="refresh" i]'),
    ).map((el) => el.tagName.toLowerCase());
    return { handlerAttributes, foreignScripts, javascriptUrls, markerElements, dangerousElements };
  });
}

/** The scan must be empty and no payload may have executed (`__xssHit`) or thrown. */
export async function expectNoXss(page: Page, obs: PageObservations, where: string): Promise<void> {
  const scan = await xssScan(page);
  expect(scan, `${where}: injected markup must not be parsed`).toEqual({
    handlerAttributes: [],
    foreignScripts: [],
    javascriptUrls: [],
    markerElements: [],
    dangerousElements: [],
  });
  expect(obs.xssHits, `${where}: no injected script may execute`).toEqual([]);
  expect(obs.pageErrors, `${where}: no uncaught error`).toEqual([]);
}
