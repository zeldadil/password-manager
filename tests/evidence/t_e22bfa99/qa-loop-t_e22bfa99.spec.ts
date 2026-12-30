/**
 * t_e22bfa99 — AC 3 loop: /resources/new graded N times in a row, dark and light,
 * each time reached by a fresh client-side navigation Vault → New resource (the
 * window in which CI run 52843149535 graded a half-committed screen). Uses the
 * suite's own helpers and gradeRoute unchanged, so every iteration must have
 * violations == [] AND incomplete == [] AND the color-contrast / target-size
 * mutations must fail. Logs one line per iteration plus a SUMMARY line.
 *
 * Not part of the suite: copied into tests/e2e/web/ by
 * tests/evidence/t_e22bfa99/reproduce.sh (or by the CI dispersion draft PR).
 */
import { test, expect } from './support/fixtures';
import { gradeRoute, type RouteRecord } from './support/axe';
import { syntheticLogin, syntheticName, syntheticUri } from './support/synthetic';

const ITERATIONS = Number(process.env.QA_LOOP_ITERATIONS ?? 20);

for (const theme of ['dark', 'light'] as const) {
  test(`QA-LOOP t_e22bfa99: /resources/new [${theme}] graded ${ITERATIONS} times in a row`, async ({ page, ui, seed }, info) => {
    test.setTimeout(60_000 + ITERATIONS * 15_000);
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
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);

    const records: RouteRecord[] = [];
    let red = 0;
    for (let i = 1; i <= ITERATIONS; i += 1) {
      // Same start state each time: the Vault page at the default height.
      await ui.openFromNav(page, 'Vault');
      await expect(ui.vaultRow(page, resource.name)).toBeVisible();
      await page.setViewportSize({ width: 1280, height: 720 });
      const before = info.errors.length;
      await ui.openShellRoute(page, '/resources/new', resource.name);
      const record = await gradeRoute(page, info, { route: '/resources/new', theme, state: `loop ${i}` }, records);
      const failed = info.errors.length > before;
      if (failed) red += 1;
      console.log(
        `QA-LOOP t_e22bfa99 ${info.project.name} theme=${theme} iter=${i} ${failed ? 'RED' : 'GREEN'} ` +
          `viewport=${record.viewportHeight} violations=${record.violations} incomplete=${record.incompleteIds.join('+') || 0} ` +
          `cc.nodes=${record.colorContrastNodes} mutation[color-contrast]=${record.mutations['color-contrast']?.join('+') || 'NONE'} ` +
          `mutation[target-size]=${record.mutations['target-size']?.join('+') || 'NONE'}`,
      );
    }
    console.log(`QA-LOOP t_e22bfa99 SUMMARY ${info.project.name} theme=${theme} iterations=${ITERATIONS} red=${red}`);
  });
}
