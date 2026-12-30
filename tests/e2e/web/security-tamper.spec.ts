/**
 * Security E2E 1 — tampered ciphertext (QA-002b, t_ee1e9be0, criterion 1).
 *
 * Card wording: "modify a ciphertext in localStorage → decryption fails cleanly".
 * On master the Web UI keeps NO ciphertext in Web Storage: by design (SEC-001,
 * apps/web/src/api/tokenStore.ts, SessionProvider.tsx, ResourceDetailModal.tsx)
 * the vault key lives in memory as a non-extractable CryptoKey and every secret
 * is fetched from the API at click time. The places a ciphertext can actually be
 * altered are therefore:
 *
 *   - at rest, in the server's record (a compromised database or backup): the
 *     blob is overwritten through PATCH, which checks only the ADR-010 §9 sizes;
 *   - in transit, in the API response (a compromised server or proxy): the
 *     response is rewritten with `page.route`, which can also send what the
 *     server would refuse to store (bad base64, wrong sizes, missing fields,
 *     another resource's ciphertext — the AAD swap of ADR-010 §4).
 *
 * The first test pins the premise itself: after unlock + reveal, Web Storage and
 * IndexedDB hold no ciphertext, key or plaintext, so there is nothing in
 * localStorage to tamper with.
 *
 * For every variant, "fails cleanly" is asserted as:
 *   - the user sees the one generic message (ADR-010 §7) and no secret element;
 *   - no technical trace (exception names, stack frames, internal error texts) in
 *     the dialog or the page;
 *   - no crash: no uncaught page error, no console error/warning, and the same
 *     session still reveals an intact resource right after (positive control);
 *   - no leak: neither the vault key (hex/base64/base64url, 16-char windows) nor
 *     the plaintext (full + 12-char windows) nor the ciphertext appears in the
 *     console, the DOM, the title, the URL, Web Storage or any request URL.
 *
 * Mutations that must turn this spec red: tests/evidence/t_ee1e9be0/mutations/.
 */

import type { Page, Route } from '@playwright/test';
import { test, expect } from './support/fixtures';
import type { SeedSession, SeededResource, StoredResourceDTO } from './support/api';
import {
  byteNeedles,
  expectNoNeedle,
  observePage,
  pageSurface,
  persistentStorage,
  textNeedles,
  TECHNICAL_TRACE,
  type Needle,
  type PageObservations,
} from './support/security';
import { syntheticLogin, syntheticName, syntheticUri } from './support/synthetic';

const DECRYPT_FAILED = 'Could not decrypt this password.';

// ─── Blob tampering ─────────────────────────────────────────────────────────

/** Flip one bit of the decoded bytes at `index` (negative = from the end). */
function flipBit(b64: string, index: number): string {
  const bytes = Buffer.from(b64, 'base64');
  const i = index < 0 ? bytes.length + index : index;
  bytes[i] ^= 0x01;
  return bytes.toString('base64');
}

type Triple = Pick<StoredResourceDTO, 'secretCiphertext' | 'secretIv' | 'secretTag'>;

interface AtRestVariant {
  kind: 'at-rest';
  name: string;
  tamper: (t: Triple) => Partial<Triple>;
}

interface InTransitVariant {
  kind: 'in-transit';
  name: string;
  /** Rewrites the resource record the API returned; `other` is an intact resource's triple. */
  tamper: (record: Record<string, unknown>, other: Triple) => Record<string, unknown>;
}

const VARIANTS: Array<AtRestVariant | InTransitVariant> = [
  // At rest: same-size alterations the server accepts and stores.
  { kind: 'at-rest', name: 'one ciphertext bit flipped (first byte)', tamper: (t) => ({ secretCiphertext: flipBit(t.secretCiphertext, 0) }) },
  { kind: 'at-rest', name: 'one ciphertext bit flipped (last byte)', tamper: (t) => ({ secretCiphertext: flipBit(t.secretCiphertext, -1) }) },
  { kind: 'at-rest', name: 'one tag bit flipped', tamper: (t) => ({ secretTag: flipBit(t.secretTag, 5) }) },
  { kind: 'at-rest', name: 'one IV bit flipped', tamper: (t) => ({ secretIv: flipBit(t.secretIv, 11) }) },
  {
    kind: 'at-rest',
    name: 'ciphertext truncated by one byte',
    tamper: (t) => ({ secretCiphertext: Buffer.from(t.secretCiphertext, 'base64').subarray(0, -1).toString('base64') }),
  },
  // In transit: what a compromised server or proxy could send.
  {
    kind: 'in-transit',
    name: "another resource's ciphertext (AAD swap, ADR-010 §4)",
    tamper: (r, other) => ({ ...r, ...other }),
  },
  { kind: 'in-transit', name: 'ciphertext not base64', tamper: (r) => ({ ...r, secretCiphertext: '%%not*base64%%' }) },
  { kind: 'in-transit', name: 'IV of the wrong size', tamper: (r) => ({ ...r, secretIv: Buffer.alloc(8, 7).toString('base64') }) },
  { kind: 'in-transit', name: 'empty ciphertext', tamper: (r) => ({ ...r, secretCiphertext: '' }) },
  {
    kind: 'in-transit',
    name: 'secret fields missing or null',
    tamper: (r) => {
      const { secretCiphertext: _c, secretIv: _i, ...rest } = r;
      return { ...rest, secretTag: null };
    },
  },
];

// ─── Helpers ────────────────────────────────────────────────────────────────

async function openDetail(page: Page, name: string) {
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: `View ${name}`, exact: true }).click();
  await expect(dialog.getByRole('heading', { name })).toBeVisible();
  return dialog;
}

async function closeDetail(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

/** Rewrite the API's GET /api/v1/resources/<id> response body (ADR-004 envelope). */
async function rewriteResourceResponse(
  page: Page,
  id: string,
  rewrite: (record: Record<string, unknown>) => Record<string, unknown>,
): Promise<void> {
  await page.route(
    (url) => url.pathname === `/api/v1/resources/${id}`,
    async (route: Route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      const envelope = (await response.json()) as { header: unknown; body: Record<string, unknown> };
      await route.fulfill({ response, json: { ...envelope, body: rewrite(envelope.body) } });
    },
  );
}

interface Scenario {
  session: SeedSession;
  needles: Needle[];
  target: SeededResource;
  control: SeededResource;
}

/** Account with a raw-key copy, one resource to tamper with and one intact control. */
async function seedScenario(seed: typeof import('./support/api')): Promise<Scenario> {
  const { session, vaultKeyBytes } = await seed.seedAccountWithVaultKeyBytes();
  const target = await seed.createResource(session, {
    name: syntheticName('tamper-target'),
    username: syntheticLogin(),
    uri: syntheticUri(),
  });
  const control = await seed.createResource(session, { name: syntheticName('tamper-control') });
  const needles = [
    ...byteNeedles('vault key', vaultKeyBytes),
    ...textNeedles('target plaintext', target.password),
    ...textNeedles('control plaintext', control.password),
  ];
  vaultKeyBytes.fill(0);
  return { session, needles, target, control };
}

/** The failure is clean: generic message, no trace, no crash, no leak. */
async function expectCleanFailure(page: Page, obs: PageObservations, scenario: Scenario, extraNeedles: Needle[]) {
  const dialog = page.getByRole('dialog');
  const alert = dialog.getByRole('alert');
  await expect(alert).toHaveText(DECRYPT_FAILED);
  await expect(dialog.locator('code.resource-detail__secret')).toHaveCount(0);
  await expect(dialog.getByText('Password hidden')).toBeAttached();
  await expect(dialog.getByRole('button', { name: 'Reveal password' })).toBeEnabled();

  const dialogText = await dialog.innerText();
  expect(dialogText, 'the dialog must carry no technical trace').not.toMatch(TECHNICAL_TRACE);
  const bodyText = await page.locator('body').innerText();
  expect(bodyText, 'the page must carry no technical trace').not.toMatch(TECHNICAL_TRACE);

  // Copy password goes through the same decryption: same generic message, nothing copied.
  await dialog.getByRole('button', { name: 'Copy password' }).click();
  await expect(alert).toHaveText(DECRYPT_FAILED);
  await expect(dialog.getByRole('status').filter({ hasText: 'Password copied.' })).toHaveCount(0);

  const needles = [...scenario.needles, ...extraNeedles];
  await obs.settle();
  expect(obs.pageErrors, 'no uncaught error in the page').toEqual([]);
  const noisy = obs.console.filter((m) => /^(error|warning|assert)/.test(m.type)).map((m) => m.type);
  expect(noisy, 'no console error/warning during a failed decryption').toEqual([]);
  expectNoNeedle('the console', obs.console.map((m) => m.text).join('\n'), needles);
  expectNoNeedle('request URLs', obs.requestUrls.join('\n'), needles);
  expectNoNeedle('the page (DOM, text, title, URL, Web Storage)', await pageSurface(page), needles);
}

/** No crash: the same session still decrypts an intact resource. */
async function expectSessionStillWorks(page: Page, control: SeededResource) {
  await closeDetail(page);
  const dialog = await openDetail(page, control.name);
  await dialog.getByRole('button', { name: 'Reveal password' }).click();
  await expect(dialog.locator('code.resource-detail__secret')).toHaveText(control.password);
  await dialog.getByRole('button', { name: 'Hide password' }).click();
  await closeDetail(page);
}

// ─── Tests ──────────────────────────────────────────────────────────────────

test.describe('tampered ciphertext', () => {
  test('positive control: the leak checks catch the key and the plaintext in each encoding', async ({ page }) => {
    // Without this, "no needle found" below could just mean the needles never match.
    const obs = await observePage(page);
    await page.goto('/login');
    const key = new Uint8Array(32).map((_, i) => (i * 37 + 11) & 0xff);
    const plaintext = `test-secret-${Buffer.from(key).toString('hex').slice(0, 32)}`;
    const leaks = {
      hex: Buffer.from(key).toString('hex').slice(10, 40),
      base64: Buffer.from(key).toString('base64').slice(3, 25),
      base64url: Buffer.from(key).toString('base64url').slice(20, 40),
      plaintextPart: plaintext.slice(15, 30),
    };
    await page.evaluate((l) => {
      console.log(`partial ${l.hex}`);
      document.body.dataset.leak = l.base64url;
      const p = document.createElement('p');
      p.textContent = `${l.base64} / ${l.plaintextPart}`;
      document.body.appendChild(p);
    }, leaks);
    await expect.poll(() => obs.console.length).toBeGreaterThan(0);
    const consoleText = obs.console.map((m) => m.text).join('\n');
    const surface = await pageSurface(page);
    const keyNeedles = byteNeedles('control key', key);
    expect(() => expectNoNeedle('console', consoleText, keyNeedles)).toThrow(/control key \(hex/);
    expect(() => expectNoNeedle('page', surface, keyNeedles)).toThrow(/control key \(base64/);
    expect(() => expectNoNeedle('page', surface, keyNeedles.filter((n) => n.label.includes('base64url')))).toThrow(
      /base64url/,
    );
    expect(() => expectNoNeedle('page', surface, textNeedles('control plaintext', plaintext))).toThrow(/window/);
    expect('Error: decryption failed\n    at decrypt (app.js:1:2345)').toMatch(TECHNICAL_TRACE);
  });

  test('premise: no ciphertext, key or plaintext is persisted in Web Storage or IndexedDB', async ({ page, ui, seed }) => {
    const obs = await observePage(page);
    const scenario = await seedScenario(seed);
    const stored = await seed.readResourceSecret(scenario.session, scenario.target.id);

    await page.goto('/login');
    await ui.signIn(page, scenario.session.account);
    const dialog = await openDetail(page, scenario.target.name);
    await dialog.getByRole('button', { name: 'Reveal password' }).click();
    await expect(dialog.locator('code.resource-detail__secret')).toHaveText(scenario.target.password);

    const persisted = await persistentStorage(page);
    expect(persisted.indexedDbNames, 'no IndexedDB database').toEqual([]);
    const webStorage = persisted.webStorage.join('\n');
    const triple: Needle[] = [
      { label: 'stored ciphertext', value: stored.resource.secretCiphertext },
      { label: 'stored IV', value: stored.resource.secretIv },
      { label: 'stored tag', value: stored.resource.secretTag },
    ];
    expectNoNeedle('Web Storage', webStorage, [...scenario.needles, ...triple]);
    // Whatever Web Storage holds (theme preference) carries no resource field at all.
    expect(webStorage).not.toContain(scenario.target.id);
    expect(webStorage).not.toMatch(/secret|cipher|vault/i);
    await obs.settle();
    expect(obs.pageErrors).toEqual([]);
  });

  for (const variant of VARIANTS) {
    test(`${variant.kind}: ${variant.name} → generic error, no trace, no crash, no leak`, async ({ page, ui, seed }) => {
      const obs = await observePage(page);
      const scenario = await seedScenario(seed);
      const { session, target, control } = scenario;
      const original = (await seed.readResourceSecret(session, target.id)).resource;
      const controlTriple = (await seed.readResourceSecret(session, control.id)).resource;
      const tripleOf = (r: Triple): Triple => ({ secretCiphertext: r.secretCiphertext, secretIv: r.secretIv, secretTag: r.secretTag });

      const extraNeedles: Needle[] = [{ label: 'original ciphertext', value: original.secretCiphertext }];

      await test.step('tamper with the ciphertext', async () => {
        if (variant.kind === 'at-rest') {
          const altered = variant.tamper(tripleOf(original));
          await seed.overwriteResourceSecretFields(session, target.id, altered);
          // The altered blob is what the server now returns (the test-side decrypt refuses it too).
          const now = (await seed.readResourceSecret(session, target.id).catch(() => null)) as null | { plaintext: string };
          expect(now, 'the stored blob must no longer decrypt').toBeNull();
          if (altered.secretCiphertext) extraNeedles.push({ label: 'tampered ciphertext', value: altered.secretCiphertext });
        } else {
          await rewriteResourceResponse(page, target.id, (record) => variant.tamper(record, tripleOf(controlTriple)));
        }
      });

      await test.step('unlock through the UI; the vault list is unaffected', async () => {
        await page.goto('/login');
        await ui.signIn(page, session.account);
        await expect(ui.vaultRow(page, target.name)).toBeVisible();
        await expect(ui.vaultRow(page, control.name)).toBeVisible();
      });

      await test.step('Reveal on the tampered resource fails cleanly', async () => {
        const dialog = await openDetail(page, target.name);
        await expect(dialog.locator('dd').filter({ hasText: target.username ?? '' }).first()).toBeVisible();
        await dialog.getByRole('button', { name: 'Reveal password' }).click();
        await expectCleanFailure(page, obs, scenario, extraNeedles);
      });

      await test.step('no crash: the same session reveals an intact resource', async () => {
        await expectSessionStillWorks(page, control);
        await obs.settle();
        expect(obs.pageErrors).toEqual([]);
      });
    });
  }
});
