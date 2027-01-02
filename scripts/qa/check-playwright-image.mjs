#!/usr/bin/env node
/**
 * check-playwright-image.mjs — t_4141f45e.
 *
 * The CI `e2e-engine` jobs run in the official Playwright image
 * (mcr.microsoft.com/playwright, pinned by digest in .github/workflows/ci.yml) and
 * install no browser themselves. That only works while the image carries the browser
 * builds the installed `@playwright/test` expects. This check asks Playwright itself
 * where those builds must be (`playwright install --dry-run`, which applies the
 * per-platform revision rules) and fails when one of them is not completely installed
 * there — typically after a `@playwright/test` bump without the image update.
 *
 * Usage: node scripts/qa/check-playwright-image.mjs <engine> [<engine> …]
 *        (engines: chromium, firefox, webkit). Exit 0 = every build present,
 *        1 = at least one missing, 2 = usage error / Playwright could not be run.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ENGINES = new Set(['chromium', 'firefox', 'webkit']);
const engines = process.argv.slice(2);
if (engines.length === 0 || engines.some((e) => !ENGINES.has(e))) {
  console.error(`usage: check-playwright-image.mjs <${[...ENGINES].join('|')}> …`);
  process.exit(2);
}

const version = JSON.parse(readFileSync('node_modules/@playwright/test/package.json', 'utf8')).version;
let out;
try {
  out = execFileSync('pnpm', ['exec', 'playwright', 'install', '--dry-run', ...engines], { encoding: 'utf8' });
} catch (e) {
  console.error(`FAIL could not run \`playwright install --dry-run\`: ${e.message}`);
  process.exit(2);
}

const locations = [...out.matchAll(/^\s*Install location:\s+(\S+)\s*$/gm)].map((m) => m[1]);
if (locations.length === 0) {
  console.error(`FAIL \`playwright install --dry-run\` listed no install location:\n${out}`);
  process.exit(2);
}

let missing = 0;
for (const dir of locations) {
  const ok = existsSync(join(dir, 'INSTALLATION_COMPLETE'));
  console.log(`${ok ? 'OK     ' : 'MISSING'} ${dir}`);
  if (!ok) missing += 1;
}
console.log(`@playwright/test ${version}, PLAYWRIGHT_BROWSERS_PATH=${process.env.PLAYWRIGHT_BROWSERS_PATH ?? '(unset)'}`);
if (missing) {
  const msg = `${missing} browser build(s) expected by @playwright/test ${version} are not in the container image. ` +
    `Update the image tag AND digest in .github/workflows/ci.yml and visual-baselines.yml to ` +
    `mcr.microsoft.com/playwright:v${version}-noble (procedure in the ci.yml comment above the e2e-engine container).`;
  console.error(`FAIL ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=Playwright image out of date::${msg}`);
  process.exit(1);
}
console.log(`PASS the image carries every browser build @playwright/test ${version} expects for: ${engines.join(', ')}`);
