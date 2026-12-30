/**
 * QA probe t_e22bfa99 — deterministic reproduction of the CI flake of
 * a11y-axe.spec.ts on /resources/new (run 52843149535, attempt 1, web-chromium).
 *
 * Mechanism read from that run's trace (tests/evidence/t_e22bfa99/README.md): the
 * router changes the URL synchronously, but React commits the new screen later,
 * from a scheduler task (react-router v7 wraps navigations in startTransition).
 * `openShellRoute('/resources/new')` waited for the URL and for *a* visible h1 —
 * the Vault page's h1, still on screen — so fitViewportToContent measured the
 * Vault page (720 px). The form then mounted ("Loading folders…/tags…", then the
 * lists), taller than 720 px, and axe graded it with its lower part clipped by the
 * scrolling <main> → color-contrast `incomplete` ("partially obscured by another
 * element") on the folder label, the Tags legend, the tag label and Cancel.
 *
 * The probe forces that order instead of waiting for a slow runner to produce it:
 * it holds React's scheduler tasks (MessagePort.postMessage, which the production
 * scheduler uses in a browser) from just before the "New resource" click, and
 * releases them on the first `page.setViewportSize` call — i.e. right after the
 * harness measured the page — or after RELEASE_FALLBACK_MS, whichever comes first
 * (a harness that waits for the new screen first is released by the fallback).
 * Everything else is the real helper and the real gradeRoute.
 *
 * Not part of the suite: it skips unless QA_PROBE=1 (tests/evidence/t_e22bfa99/).
 */
import type { Page } from '@playwright/test';
import { test, expect } from './support/fixtures';
import { gradeRoute, type RouteRecord } from './support/axe';
import { syntheticLogin, syntheticName, syntheticUri } from './support/synthetic';

const ITERATIONS = Number(process.env.QA_PROBE_ITERATIONS ?? 3);
const RELEASE_FALLBACK_MS = 1_000;

test.skip(!process.env.QA_PROBE, 'QA probe: run explicitly with QA_PROBE=1');

async function holdReactScheduler(page: Page): Promise<void> {
  await page.evaluate((fallbackMs) => {
    type Held = { on: boolean; queue: Array<[MessagePort, unknown[]]>; held: number; releasedBy: string };
    const w = window as unknown as { __qaHold?: Held; __qaRelease?: (by: string) => void };
    const original = MessagePort.prototype.postMessage;
    const state: Held = { on: true, queue: [], held: 0, releasedBy: 'none' };
    w.__qaHold = state;
    MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]) {
      if (state.on) {
        state.held += 1;
        state.queue.push([this, args]);
        return;
      }
      return (original as (...a: unknown[]) => void).apply(this, args);
    } as typeof original;
    w.__qaRelease = (by: string) => {
      if (!state.on) return;
      state.on = false;
      state.releasedBy = by;
      MessagePort.prototype.postMessage = original;
      for (const [port, args] of state.queue.splice(0)) (original as (...a: unknown[]) => void).apply(port, args);
    };
    setTimeout(() => w.__qaRelease?.('fallback-timer'), fallbackMs);
  }, RELEASE_FALLBACK_MS);
}

async function release(page: Page, by: string): Promise<void> {
  await page.evaluate((b) => (window as unknown as { __qaRelease?: (x: string) => void }).__qaRelease?.(b), by);
}

async function holdState(page: Page): Promise<{ held: number; releasedBy: string }> {
  return page.evaluate(() => {
    const s = (window as unknown as { __qaHold?: { held: number; releasedBy: string } }).__qaHold;
    return { held: s?.held ?? -1, releasedBy: s?.releasedBy ?? 'none' };
  });
}

for (const theme of ['dark', 'light'] as const) {
  test(`QA-PROBE t_e22bfa99: Vault → /resources/new [${theme}], screen committed after the viewport is measured`, async ({ page, ui, seed }, info) => {
    test.setTimeout(30_000 + ITERATIONS * 30_000);
    const session = await seed.seedAccount();
    const folder = await seed.createFolder(session, { name: syntheticName('folder') });
    const tag = await seed.createTag(session, { name: syntheticName('tag') });
    const resource = await seed.createResource(session, {
      name: syntheticName('a11y'),
      username: syntheticLogin(),
      uri: syntheticUri(),
      folderId: folder.id,
      tagIds: [tag.id],
    });
    await seed.createResource(session, { name: syntheticName('a11y-b'), username: syntheticLogin() });

    await page.goto('/login');
    await ui.signIn(page, session.account);
    if (theme === 'light') await page.getByRole('button', { name: 'Switch to light mode' }).click();

    // Release the held scheduler tasks right after the harness measured the page.
    const realSetViewportSize = page.setViewportSize.bind(page);
    page.setViewportSize = async (size) => {
      await release(page, `setViewportSize(${size.height})`);
      return realSetViewportSize(size);
    };

    let raced = 0;
    let incomplete = 0;
    for (let i = 1; i <= ITERATIONS; i += 1) {
      await ui.openFromNav(page, 'Vault');
      await expect(ui.vaultRow(page, resource.name)).toBeVisible();
      await realSetViewportSize({ width: 1280, height: 720 });
      // ui.openShellRoute('/resources/new') = openFromNav('Vault') + click; hold just before the click.
      const openFromNav = ui.openFromNav;
      ui.openFromNav = async (p, name) => {
        await openFromNav(p, name);
        await holdReactScheduler(p);
      };
      try {
        if (process.env.QA_PROBE_OLD_HELPER) {
          // master 5b25edf's openShellRoute('/resources/new'), verbatim: URL + any h1.
          await ui.openFromNav(page, 'Vault');
          await page.getByRole('link', { name: 'New resource', exact: true }).click();
          await expect(page).toHaveURL(/\/resources\/new$/);
          await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        } else {
          await ui.openShellRoute(page, '/resources/new', resource.name);
        }
      } finally {
        ui.openFromNav = openFromNav;
      }
      const h1AfterOpen = (await page.getByRole('heading', { level: 1 }).allTextContents()).join('|');
      if (h1AfterOpen !== 'New resource') raced += 1;
      const records: RouteRecord[] = [];
      const record = await gradeRoute(page, info, { route: '/resources/new', theme, state: `probe ${i}` }, records);
      const hold = await holdState(page);
      if (record.incompleteIds.length > 0) incomplete += 1;
      console.log(
        `QA-PROBE t_e22bfa99 theme=${theme} iter=${i} held=${hold.held} releasedBy=${hold.releasedBy} ` +
          `h1AfterOpen=${h1AfterOpen} viewport=${record.viewportHeight} ` +
          `incomplete=${record.incompleteIds.join('+') || 0} violations=${record.violations} ` +
          `mutation[color-contrast]=${record.mutations['color-contrast']?.join('+') || 'NONE'}`,
      );
    }
    console.log(`QA-PROBE t_e22bfa99 SUMMARY theme=${theme} iterations=${ITERATIONS} raced=${raced} incomplete=${incomplete}`);
  });
}
