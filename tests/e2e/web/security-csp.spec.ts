/**
 * Security E2E 3 — Content Security Policy (QA-002b, t_ee1e9be0, criterion 3;
 * served policy: t_8e08359a).
 *
 * Criterion: CSP violations are reported — a deliberate violation is reported,
 * and the nominal journey raises none.
 *
 * Policy: SEC-001 Vector 3 (decision t_c1c9b52e), the constant
 * WEB_CONTENT_SECURITY_POLICY in apps/web/csp.ts:
 *   default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self';
 *   img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none';
 *   form-action 'self'; frame-ancestors 'none'
 * It is sent as a response header by `vite preview` (preview.headers in
 * apps/web/vite.config.ts) — the built bundle this suite runs — and by the
 * production reverse proxy. Not by the Vite dev server (inline React Refresh
 * preamble), and never as a `<meta>` copy.
 *
 * Tests
 *   1. every app document is served with exactly that policy, no meta copy.
 *   2. the served app blocks + reports a deliberate inline-script violation.
 *   3. positive control: with the SEC-001 reference policy (`script-src 'self';
 *      object-src 'none'`) injected the way a proxy would add it, deliberate
 *      violations ARE blocked and DO arrive as `securitypolicyviolation` events.
 *      Without this, "no violation" in 4/5 would prove nothing.
 *   4. the bundle is compatible with the served policy: the first key derivation
 *      (Argon2id WASM, needs 'wasm-unsafe-eval') completes with no violation.
 *   5. under the served policy, the nominal journey (register → unlock → create
 *      through the form → reveal → lock → unlock) raises no violation and no CSP
 *      console message.
 *
 * Tests 1, 2, 4 and 5 also assert that the documents they load carry the served
 * policy, so they turn red if preview.headers stops sending it (negative control,
 * t_8e08359a).
 *
 * Mutations that must turn this spec red: tests/evidence/t_ee1e9be0/mutations/.
 */

import type { Page } from '@playwright/test';
import { test, expect, DERIVATION_TIMEOUT_MS } from './support/fixtures';
import { observePage, type PageObservations } from './support/security';
import { syntheticAccount, syntheticName, syntheticSecretPassword } from './support/synthetic';
import { WEB_CONTENT_SECURITY_POLICY } from '../../../apps/web/csp';

/** SEC-001 V3 / ORG-15 reference policy (positive control only, test 3). */
const SEC001_POLICY = "script-src 'self'; object-src 'none'";

/** Every app document the router serves (vite preview's SPA fallback included). */
const APP_DOCUMENTS = ['/', '/login', '/register', '/unlock', '/vault'];

type DocumentPolicy = { url: string; policy: string | null };

/**
 * Records the Content-Security-Policy header of every document response the page
 * receives (`null` when absent), so a test can prove it ran under the served policy.
 */
function trackDocumentPolicies(page: Page): DocumentPolicy[] {
  const seen: DocumentPolicy[] = [];
  page.on('response', (response) => {
    if (response.request().resourceType() !== 'document') return;
    seen.push({ url: new URL(response.url()).pathname, policy: response.headers()['content-security-policy'] ?? null });
  });
  return seen;
}

/** At least one document was loaded, and every one carried exactly the served policy. */
function expectServedPolicy(seen: DocumentPolicy[]): void {
  expect(seen.length, 'at least one document was loaded').toBeGreaterThan(0);
  for (const doc of seen) {
    expect(doc.policy, `${doc.url} is served with the SEC-001 web policy`).toBe(WEB_CONTENT_SECURITY_POLICY);
  }
}

/** Serve every HTML document with `policy` as a response header (what a proxy would add). */
async function servePolicy(page: Page, policy: string): Promise<void> {
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': policy } });
  });
}

/**
 * Two deliberate violations of `script-src 'self'`: an inline <script> element and
 * an inline event-handler attribute. Returns whether either of them ran.
 */
async function attemptInlineScripts(page: Page): Promise<{ inlineScriptRan: boolean; inlineHandlerRan: boolean }> {
  return page.evaluate(async () => {
    const w = window as unknown as { __cspInlineScript?: boolean; __cspInlineHandler?: boolean };
    const s = document.createElement('script');
    s.textContent = 'window.__cspInlineScript = true';
    document.head.appendChild(s);
    const b = document.createElement('button');
    b.setAttribute('onclick', 'window.__cspInlineHandler = true');
    document.body.appendChild(b);
    b.click();
    b.remove();
    s.remove();
    await new Promise((r) => setTimeout(r, 250));
    return { inlineScriptRan: w.__cspInlineScript === true, inlineHandlerRan: w.__cspInlineHandler === true };
  });
}

/** Both attempts were blocked AND each produced a reported, enforced script-src violation. */
async function expectBlockedAndReported(page: Page, obs: PageObservations): Promise<void> {
  const ran = await attemptInlineScripts(page);
  expect(ran, 'deliberate inline scripts must be blocked').toEqual({ inlineScriptRan: false, inlineHandlerRan: false });
  await expect
    .poll(() => obs.cspViolations.filter((v) => /^script-src/.test(v.directive)).length, {
      message: 'each blocked inline script must raise a securitypolicyviolation event',
      timeout: 5_000,
    })
    .toBeGreaterThanOrEqual(2);
  expect(obs.cspViolations.every((v) => v.disposition === 'enforce')).toBe(true);
}

/** CSP-related console lines (browsers log every violation). */
function cspConsoleLines(obs: PageObservations): string[] {
  return obs.console.map((m) => m.text).filter((t) => /content.security.policy|\bCSP\b/i.test(t));
}

test.describe('Content Security Policy', () => {
  test('every app document is served with the SEC-001 web policy, and no meta copy', async ({ page }) => {
    for (const path of APP_DOCUMENTS) {
      const response = await page.goto(path);
      const header = (await response?.allHeaders())?.['content-security-policy'] ?? '';
      expect(header, `${path}: Content-Security-Policy header`).toBe(WEB_CONTENT_SECURITY_POLICY);
      const meta = await page.evaluate(
        () => document.querySelector('meta[http-equiv="Content-Security-Policy" i]')?.getAttribute('content') ?? '',
      );
      expect(meta, `${path}: no <meta> copy of the policy`).toBe('');
      const scriptSrc = /(?:^|;)\s*script-src\s+([^;]*)/i.exec(header)?.[1] ?? '';
      expect(scriptSrc).toContain("'self'");
      expect(scriptSrc).toContain("'wasm-unsafe-eval'");
      expect(scriptSrc).not.toMatch(/'unsafe-inline'|'unsafe-eval'|\*/);
      expect(header).toMatch(/(?:^|;)\s*object-src\s+'none'/i);
    }
  });

  test('the served app blocks and reports a deliberate inline-script violation', async ({ page }) => {
    const docs = trackDocumentPolicies(page);
    const obs = await observePage(page);
    await page.goto('/login');
    await expect(page.locator('#masterPassword')).toBeVisible();
    expectServedPolicy(docs);
    expect(obs.cspViolations, 'loading the login screen raises no violation').toEqual([]);
    await expectBlockedAndReported(page, obs);
  });

  test('positive control: under the SEC-001 policy a deliberate violation is blocked and reported', async ({ page }) => {
    const obs = await observePage(page);
    await servePolicy(page, SEC001_POLICY);
    await page.goto('/login');
    await expect(page.locator('#masterPassword')).toBeVisible();
    expect(obs.cspViolations, 'loading the login screen raises no violation').toEqual([]);
    await expectBlockedAndReported(page, obs);
  });

  test("the bundle is compatible with the served policy (first key derivation, 'wasm-unsafe-eval')", async ({ page }) => {
    // Bounded so the test always ends on an assertion, never on the test timeout.
    test.setTimeout(DERIVATION_TIMEOUT_MS + 30_000);
    const docs = trackDocumentPolicies(page);
    const obs = await observePage(page);
    const account = syntheticAccount();
    await page.goto('/register');
    await page.getByLabel('Email').fill(account.email);
    await page.getByLabel('Username').fill(account.username);
    await page.getByLabel('Master password', { exact: true }).fill(account.masterPassword);
    await page.getByLabel('Confirm master password').fill(account.masterPassword);
    await page.getByRole('checkbox', { name: 'I understand that my master password cannot be recovered' }).check();
    await page.getByRole('button', { name: 'Create account' }).click();
    // Whichever comes first: registration completes, a violation is reported, or
    // the engine logs a CSP refusal to the console.
    const settled = () => obs.cspViolations.length > 0 || cspConsoleLines(obs).length > 0 || page.url().endsWith('/login');
    await expect.poll(settled, { timeout: DERIVATION_TIMEOUT_MS }).toBe(true).catch(() => undefined);
    // Engine-level record of what happened (directive names and booleans only).
    const observed = {
      registered: page.url().endsWith('/login'),
      violations: obs.cspViolations.map((v) => `${v.directive}:${v.blockedURI}`),
      cspConsoleLines: cspConsoleLines(obs).length,
    };
    test.info().annotations.push({ type: 'observed', description: JSON.stringify(observed) });
    console.log(`QA-OBSERVED ${test.info().project.name} ${JSON.stringify(observed)}`);
    expect(observed.violations, 'no violation during the Argon2id derivation').toEqual([]);
    expect(observed.cspConsoleLines, 'no CSP refusal in the console').toBe(0);
    expect(observed.registered, 'registration completes under the policy').toBe(true);
    expectServedPolicy(docs);
  });

  test('under the served policy the nominal journey raises no violation', async ({
    page,
    ui,
    seed,
  }) => {
    test.setTimeout(240_000);
    const docs = trackDocumentPolicies(page);
    const obs = await observePage(page);
    const account = syntheticAccount();
    const name = syntheticName('csp');
    const pw = syntheticSecretPassword();

    await test.step('register and unlock through the UI (Argon2id WASM in the browser)', async () => {
      await ui.register(page, account);
      await ui.signIn(page, account);
    });

    await test.step('create a resource through the form, then reveal it', async () => {
      await page.getByRole('link', { name: 'New resource', exact: true }).click();
      await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
      await page.getByRole('textbox', { name: 'Password', exact: true }).fill(pw);
      await page.getByRole('button', { name: 'Create resource' }).click();
      await expect(page).toHaveURL(/\/vault$/);
      const dialog = page.getByRole('dialog');
      await page.getByRole('button', { name: `View ${name}`, exact: true }).click();
      await dialog.getByRole('button', { name: 'Reveal password' }).click();
      await expect(dialog.locator('code.resource-detail__secret')).toHaveText(pw);
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    });

    await test.step('lock, then unlock again', async () => {
      await page.getByRole('button', { name: 'Lock vault' }).click();
      await expect(page).toHaveURL(/\/unlock$/);
      await ui.signIn(page, account);
      await expect(ui.vaultRow(page, name)).toBeVisible();
    });

    // The journey really ran under the policy: the API sees what the form stored.
    const api = await seed.unlockRegisteredAccount(account);
    expect((await seed.listResources(api)).map((r) => r.name)).toContain(name);

    await obs.settle();
    expectServedPolicy(docs);
    expect(obs.cspViolations, 'no securitypolicyviolation on the nominal journey').toEqual([]);
    expect(cspConsoleLines(obs), 'no CSP message in the console').toEqual([]);
    expect(obs.pageErrors).toEqual([]);
  });
});
