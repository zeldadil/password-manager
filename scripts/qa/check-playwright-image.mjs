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
 * there — typically after a `@playwright/test` bump without the image update. It also
 * checks that PLAYWRIGHT_IMAGE is identical in ci.yml and visual-baselines.yml with a tag
 * equal to `@playwright/test`, and that the generic sans/monospace families have a Bold face
 * (tests/e2e/support/fontconfig/fonts.conf).
 *
 * Usage: node scripts/qa/check-playwright-image.mjs <engine> [<engine> …]
 *        (engines: chromium, firefox, webkit). Run inside the image
 *        (scripts/qa/e2e-in-image.sh). Exit 0 = all checks pass, 1 = a build is missing,
 *        the pin is wrong or the fonts are not as expected, 2 = usage error / Playwright
 *        could not be run.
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

// 1. The pinned image reference: same in both workflows, and its tag = @playwright/test.
const WORKFLOWS = ['.github/workflows/ci.yml', '.github/workflows/visual-baselines.yml'];
const IMAGE_RE = /^\s*PLAYWRIGHT_IMAGE:\s*"?(\S+?)"?\s*$/m;
const image = process.env.PLAYWRIGHT_IMAGE ?? '';
const refs = WORKFLOWS.map((f) => [f, (readFileSync(f, 'utf8').match(IMAGE_RE) ?? [])[1] ?? null]);
const tag = image.match(/^mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-[a-z]+@sha256:[0-9a-f]{64}$/);
const imageErrors = [];
if (!tag) imageErrors.push(`PLAYWRIGHT_IMAGE (${image || 'unset'}) is not mcr.microsoft.com/playwright:v<version>-<ubuntu>@sha256:<64 hex>`);
else if (tag[1] !== version) imageErrors.push(`the image tag is v${tag[1]} but @playwright/test is ${version}`);
for (const [f, ref] of refs) if (ref !== image) imageErrors.push(`${f} pins ${ref ?? 'no PLAYWRIGHT_IMAGE'}, this job runs ${image || 'none'}`);
for (const e of imageErrors) console.error(`FAIL ${e}`);
if (!imageErrors.length) console.log(`OK      image ${image} (tag = @playwright/test ${version}, same in ${WORKFLOWS.join(' and ')})`);

// 2. The browser builds this Playwright expects are installed in the image.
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
// 2b. Fonts (tests/e2e/support/fontconfig/fonts.conf): the generic sans and monospace
// families must have a real Bold face, or every font-weight renders alike and the visual
// baselines go blind to weight changes (the image's own default is a CJK font with a
// single face).
const fontErrors = [];
for (const [pattern, wantFamily, wantStyle] of [
  ['sans-serif', 'Liberation Sans', 'Regular'],
  ['sans-serif:weight=200', 'Liberation Sans', 'Bold'],
  ['monospace', 'Liberation Mono', 'Regular'],
  ['monospace:weight=200', 'Liberation Mono', 'Bold'],
]) {
  let got = '';
  try {
    got = execFileSync('fc-match', ['--format=%{family[0]}|%{style[0]}', pattern], { encoding: 'utf8' }).trim();
  } catch (e) {
    got = `fc-match failed: ${e.message}`;
  }
  const ok = got === `${wantFamily}|${wantStyle}`;
  console.log(`${ok ? 'OK     ' : 'MISSING'} font ${pattern} → ${got} (want ${wantFamily}|${wantStyle}, FONTCONFIG_FILE=${process.env.FONTCONFIG_FILE ?? 'unset'})`);
  if (!ok) fontErrors.push(`${pattern} resolves to ${got}, not ${wantFamily} ${wantStyle}`);
}
imageErrors.push(...fontErrors);

console.log(`@playwright/test ${version}, PLAYWRIGHT_BROWSERS_PATH=${process.env.PLAYWRIGHT_BROWSERS_PATH ?? '(unset)'}`);
if (missing || imageErrors.length) {
  const msg = `${missing} browser build(s) expected by @playwright/test ${version} missing from the image, ` +
    `${imageErrors.length} image pin or font error(s). Pin mcr.microsoft.com/playwright:v${version}-<ubuntu>@sha256:<digest> ` +
    `as PLAYWRIGHT_IMAGE in .github/workflows/ci.yml and visual-baselines.yml (procedure in the ci.yml comment).`;
  console.error(`FAIL ${msg}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=Playwright image out of date::${msg}`);
  process.exit(1);
}
console.log(`PASS pinned image, browser builds of @playwright/test ${version} for ${engines.join(', ')}, and fonts are as expected`);
