#!/usr/bin/env node
/**
 * install-script-allowlist.mjs — ADR-013 §5 (t_8a10e1af).
 *
 * The root package.json sets `pnpm.onlyBuiltDependencies`. pnpm then runs the
 * preinstall/install/postinstall scripts of those packages only, and skips
 * every other package's install script. This script guards that list.
 *
 * Modes (they can be combined):
 *
 *   (default)          FROZEN check. The list in the root package.json must be
 *                      exactly ALLOWED_BUILDS below (same names, no duplicates),
 *                      and nothing may widen or bypass it: no
 *                      `pnpm.onlyBuiltDependenciesFile`, no
 *                      `pnpm.neverBuiltDependencies`, and no
 *                      only-built / never-built / ignore-scripts key in .npmrc.
 *                      A change to the list therefore needs an edit to this
 *                      file too, in a reviewed PR.
 *
 *   --installed        After `pnpm install`: list every installed package that
 *                      declares an install hook (or a binding.gyp, which npm
 *                      and pnpm build implicitly) and say whether it is allowed
 *                      (runs) or skipped. Fails if an allowed name is no longer
 *                      installed with a hook (stale entry — the list must stay
 *                      minimal).
 *
 *   --pr-review=<base-package.json>
 *                      Pull-request check. Compares the base branch's list with
 *                      the head's. When they differ, the PR must carry the
 *                      label "ADR-013 §5 review" or state "ADR-013 §5 review" in
 *                      its body. Labels come from $PR_LABELS (JSON array of
 *                      names), the body from $PR_BODY. Both are read from the
 *                      environment, never interpolated into a shell.
 *
 * Options: --root=<dir> (default: the repository root).
 * Exit 0 = pass · 1 = a check failed · 2 = usage / unreadable input.
 */

import { existsSync, readdirSync, readFileSync, lstatSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** ADR-013 §5 — the reviewed allow-list. Change only with an ADR-013 §5 review. */
export const ALLOWED_BUILDS = Object.freeze(['argon2', 'better-sqlite3', 'esbuild']);

export const REVIEW_MARK = 'ADR-013 §5 review';

const HOOKS = ['preinstall', 'install', 'postinstall'];
const NPMRC_FORBIDDEN = /^\s*(only-built-dependencies|only-built-dependencies-file|never-built-dependencies|ignore-scripts)\b/i;
const PNPM_READS_FIELD = /^pnpm@(9|10)\.\d+\.\d+/;

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(HERE, '..', '..');

/** Returns the list (or undefined) from a parsed root package.json. */
export function listOf(pkg) {
  return pkg?.pnpm?.onlyBuiltDependencies;
}

/** FROZEN check on a parsed package.json + raw .npmrc text. Returns error strings. */
export function checkFrozen(pkg, npmrcText = '') {
  const errors = [];
  const list = listOf(pkg);
  if (!Array.isArray(list)) {
    errors.push('package.json: pnpm.onlyBuiltDependencies is missing or not an array — every install script would run');
  } else {
    const dupes = list.filter((n, i) => list.indexOf(n) !== i);
    if (dupes.length) errors.push(`package.json: duplicate entries in pnpm.onlyBuiltDependencies: ${dupes.join(', ')}`);
    const extra = list.filter((n) => !ALLOWED_BUILDS.includes(n));
    const missing = ALLOWED_BUILDS.filter((n) => !list.includes(n));
    if (extra.length) errors.push(`package.json: not in the ADR-013 §5 allow-list: ${extra.join(', ')}`);
    if (missing.length) errors.push(`package.json: missing from pnpm.onlyBuiltDependencies: ${missing.join(', ')}`);
  }
  if (pkg?.pnpm && 'onlyBuiltDependenciesFile' in pkg.pnpm) {
    errors.push('package.json: pnpm.onlyBuiltDependenciesFile is not allowed (it moves the list out of review)');
  }
  if (pkg?.pnpm && 'neverBuiltDependencies' in pkg.pnpm) {
    errors.push('package.json: pnpm.neverBuiltDependencies is not allowed (pnpm uses it INSTEAD of the allow-list)');
  }
  for (const [i, line] of npmrcText.split(/\r?\n/).entries()) {
    if (NPMRC_FORBIDDEN.test(line)) errors.push(`.npmrc:${i + 1}: build-script setting not allowed here: ${line.trim()}`);
  }
  // pnpm 9 and 10 read the list from package.json `pnpm`. Newer pnpm ignores
  // that field (observed: pnpm 12.4.1 warns "The pnpm field in package.json is
  // no longer read"), so a pnpm upgrade must move the list and update this
  // check in the same reviewed PR.
  if (pkg && !PNPM_READS_FIELD.test(String(pkg.packageManager ?? ''))) {
    errors.push(
      `package.json: packageManager "${pkg.packageManager ?? ''}" — only pnpm 9/10 read pnpm.onlyBuiltDependencies from package.json; move the list and update scripts/qa/install-script-allowlist.mjs`,
    );
  }
  return errors;
}

/** --pr-review: returns { changed, ok, message }. */
export function checkReview(baseList, headList, labels = [], body = '') {
  const norm = (l) => (Array.isArray(l) ? [...l].sort() : null);
  const changed = JSON.stringify(norm(baseList)) !== JSON.stringify(norm(headList));
  if (!changed) return { changed, ok: true, message: 'allow-list unchanged by this PR' };
  const hasLabel = labels.some((l) => String(l).trim() === REVIEW_MARK);
  const hasMention = String(body ?? '').includes(REVIEW_MARK);
  const ok = hasLabel || hasMention;
  const diff = `base=${JSON.stringify(baseList ?? null)} head=${JSON.stringify(headList ?? null)}`;
  return {
    changed,
    ok,
    message: ok
      ? `allow-list changed (${diff}); review marked by ${hasLabel ? 'label' : 'PR body'}`
      : `allow-list changed (${diff}) but the PR has neither the label nor the mention "${REVIEW_MARK}"`,
  };
}

/** Scan node_modules/.pnpm for packages declaring an install hook. */
export function scanInstalled(root) {
  const store = join(root, 'node_modules', '.pnpm');
  if (!existsSync(store)) return null;
  const found = new Map();
  for (const entry of readdirSync(store)) {
    const nm = join(store, entry, 'node_modules');
    if (!existsSync(nm)) continue;
    const dirs = [];
    for (const d of readdirSync(nm)) {
      if (d.startsWith('@')) for (const s of readdirSync(join(nm, d))) dirs.push(join(nm, d, s));
      else dirs.push(join(nm, d));
    }
    for (const dir of dirs) {
      // Only the package's own directory; its dependencies are symlinks.
      if (lstatSync(dir).isSymbolicLink()) continue;
      const pj = join(dir, 'package.json');
      if (!existsSync(pj)) continue;
      let p;
      try {
        p = JSON.parse(readFileSync(pj, 'utf8'));
      } catch {
        continue;
      }
      const hooks = HOOKS.filter((h) => p.scripts?.[h]);
      if (existsSync(join(dir, 'binding.gyp')) && !hooks.includes('install')) hooks.push('binding.gyp');
      if (hooks.length) found.set(`${p.name}@${p.version}`, { name: p.name, version: p.version, hooks });
    }
  }
  return [...found.values()].sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`));
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function main(argv) {
  const args = Object.fromEntries(
    argv.map((a) => {
      const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
      if (!m) return [a, true];
      return [m[1], m[2] ?? true];
    }),
  );
  const root = resolve(typeof args.root === 'string' ? args.root : DEFAULT_ROOT);
  let pkg;
  try {
    pkg = readJson(join(root, 'package.json'));
  } catch (e) {
    console.error(`cannot read ${join(root, 'package.json')}: ${e.message}`);
    return 2;
  }
  const npmrcPath = join(root, '.npmrc');
  const npmrc = existsSync(npmrcPath) ? readFileSync(npmrcPath, 'utf8') : '';
  let failed = false;

  const frozen = checkFrozen(pkg, npmrc);
  if (frozen.length) {
    failed = true;
    for (const e of frozen) console.log(`::error title=ADR-013 §5 install-script allow-list::${e}`);
  } else {
    console.log(`PASS frozen: pnpm.onlyBuiltDependencies = ${JSON.stringify(listOf(pkg))}`);
  }

  if (args.installed) {
    const list = Array.isArray(listOf(pkg)) ? listOf(pkg) : [];
    const pkgs = scanInstalled(root);
    if (pkgs === null) {
      console.error('--installed: node_modules/.pnpm not found — run pnpm install first');
      return 2;
    }
    console.log('Installed packages with an install hook:');
    for (const p of pkgs) {
      const verdict = list.includes(p.name) ? 'ALLOWED (runs)' : 'SKIPPED (not in allow-list)';
      console.log(`  ${p.name}@${p.version} [${p.hooks.join(', ')}] → ${verdict}`);
    }
    const stale = list.filter((n) => !pkgs.some((p) => p.name === n));
    if (stale.length) {
      failed = true;
      console.log(`::error title=ADR-013 §5 install-script allow-list::stale entries (no installed package with a hook): ${stale.join(', ')}`);
    }
  }

  if (args['pr-review']) {
    if (typeof args['pr-review'] !== 'string') {
      console.error('--pr-review needs the path of the base branch package.json');
      return 2;
    }
    let base;
    try {
      base = readJson(args['pr-review']);
    } catch (e) {
      console.error(`cannot read base package.json ${args['pr-review']}: ${e.message}`);
      return 2;
    }
    let labels = [];
    try {
      labels = JSON.parse(process.env.PR_LABELS || '[]');
    } catch {
      console.error('PR_LABELS is not a JSON array');
      return 2;
    }
    const r = checkReview(listOf(base), listOf(pkg), Array.isArray(labels) ? labels : [], process.env.PR_BODY || '');
    if (r.ok) console.log(`PASS review: ${r.message}`);
    else {
      failed = true;
      console.log(`::error title=ADR-013 §5 install-script allow-list::${r.message}`);
    }
  }

  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
