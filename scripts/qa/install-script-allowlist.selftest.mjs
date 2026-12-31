#!/usr/bin/env node
/**
 * install-script-allowlist.selftest.mjs — ADR-013 §5 (t_8a10e1af) non-vacuity
 * proof for scripts/qa/install-script-allowlist.mjs, plus a REAL pnpm run that
 * shows a package outside the allow-list no longer runs its install script.
 *
 *   F*  FROZEN check (pure function + CLI on temp roots)
 *       F0 repository root                                   → PASS (control)
 *       F1 extra name / F2 missing name / F3 duplicate        → FAIL
 *       F4 list absent / F5 onlyBuiltDependenciesFile
 *       F6 neverBuiltDependencies / F7 .npmrc bypass key      → FAIL
 *       F8 same names, other order                           → PASS
 *   R*  PR review check
 *       R0 unchanged → PASS · R1 changed, no mark → FAIL
 *       R2 changed + label → PASS · R3 changed + body mention → PASS
 *       R4 near-miss label ("ADR-013 review") → FAIL · R5 list removed → FAIL
 *       R6 CLI: a exit 1 with ::error · b unchanged → 0 · c bad base → 2
 *          d mention in $PR_BODY → 0 + PASS review · e label in $PR_LABELS → 0 + PASS review
 *   I*  --installed on a synthetic node_modules/.pnpm
 *       I0 allowed + skipped verdicts listed · I1 stale entry → exit 1
 *   P*  real pnpm (skipped with --no-pnpm). Synthetic local tarballs only, no
 *       registry: `esbuild` (a fake with the allow-listed NAME, postinstall) and
 *       `pm-hook-probe` (preinstall + install + postinstall). Every hook
 *       writes a marker file.
 *       P0 control: no pnpm.onlyBuiltDependencies → all 4 markers (the probe works)
 *       P1 the root package.json allow-list         → esbuild marker only;
 *          none of pm-hook-probe's 3 hooks ran
 *       P2 pm-hook-probe added to the list           → its 3 markers appear
 *
 * Exit 0 = all cases pass · 1 = at least one case failed.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOWED_BUILDS, REVIEW_MARK, checkFrozen, checkReview, listOf } from './install-script-allowlist.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const CHECK = join(HERE, 'install-script-allowlist.mjs');
const NO_PNPM = process.argv.includes('--no-pnpm');

let failed = 0;
let passed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed += 1;
    console.log(`PASS ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL ${name}${detail ? `\n  ${detail}` : ''}`);
  }
}

const work = mkdtempSync(join(tmpdir(), 'pm-allowlist-selftest-'));
const rootPkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const pkgWith = (pnpm, packageManager = 'pnpm@9.12.0') => ({
  name: 'probe-root',
  private: true,
  packageManager,
  ...(pnpm === undefined ? {} : { pnpm }),
});

function cli(args, env = {}) {
  const r = spawnSync(process.execPath, [CHECK, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
function tempRoot(name, pkg, npmrc) {
  const d = join(work, name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'package.json'), JSON.stringify(pkg, null, 2));
  if (npmrc !== undefined) writeFileSync(join(d, '.npmrc'), npmrc);
  return d;
}

try {
  // ---------------------------------------------------------------- F: frozen
  const f0 = cli([`--root=${ROOT}`]);
  check('F0 repository root passes the frozen check', f0.code === 0 && /PASS frozen/.test(f0.out), f0.out);
  check('F0b root list is exactly the ADR-013 §5 list', JSON.stringify(listOf(rootPkg)) === JSON.stringify(['argon2', 'better-sqlite3', 'esbuild']));
  check('F0c ALLOWED_BUILDS is frozen', Object.isFrozen(ALLOWED_BUILDS));

  const extra = tempRoot('f1', pkgWith({ onlyBuiltDependencies: [...ALLOWED_BUILDS, 'core-js'] }));
  const f1 = cli([`--root=${extra}`]);
  check('F1 extra name → exit 1, names it', f1.code === 1 && /not in the ADR-013 §5 allow-list: core-js/.test(f1.out), f1.out);

  const f2 = checkFrozen(pkgWith({ onlyBuiltDependencies: ['argon2', 'esbuild'] }));
  check('F2 missing name → error', f2.some((e) => /missing .*better-sqlite3/.test(e)), JSON.stringify(f2));

  const f3 = checkFrozen(pkgWith({ onlyBuiltDependencies: [...ALLOWED_BUILDS, 'esbuild'] }));
  check('F3 duplicate → error', f3.some((e) => /duplicate entries .*esbuild/.test(e)), JSON.stringify(f3));

  const f4root = tempRoot('f4', pkgWith(undefined));
  const f4 = cli([`--root=${f4root}`]);
  check('F4 list absent → exit 1', f4.code === 1 && /missing or not an array/.test(f4.out), f4.out);

  const f5 = checkFrozen(pkgWith({ onlyBuiltDependencies: [...ALLOWED_BUILDS], onlyBuiltDependenciesFile: 'x.json' }));
  check('F5 onlyBuiltDependenciesFile → error', f5.some((e) => /onlyBuiltDependenciesFile/.test(e)), JSON.stringify(f5));

  const f6 = checkFrozen(pkgWith({ onlyBuiltDependencies: [...ALLOWED_BUILDS], neverBuiltDependencies: [] }));
  check('F6 neverBuiltDependencies → error', f6.some((e) => /neverBuiltDependencies/.test(e)), JSON.stringify(f6));

  const f7root = tempRoot('f7', pkgWith({ onlyBuiltDependencies: [...ALLOWED_BUILDS] }), 'engine-strict=true\nonly-built-dependencies[]=core-js\n');
  const f7 = cli([`--root=${f7root}`]);
  check('F7 .npmrc only-built-dependencies → exit 1 with line', f7.code === 1 && /\.npmrc:2/.test(f7.out), f7.out);
  const f7b = checkFrozen(pkgWith({ onlyBuiltDependencies: [...ALLOWED_BUILDS] }), 'ignore-scripts=false\n');
  check('F7b .npmrc ignore-scripts → error', f7b.length === 1, JSON.stringify(f7b));
  const f7c = checkFrozen(pkgWith({ onlyBuiltDependencies: [...ALLOWED_BUILDS] }), '# only-built-dependencies is set in package.json\nengine-strict=true\n');
  check('F7c a comment mentioning the key is not a setting', f7c.length === 0, JSON.stringify(f7c));

  const f8 = checkFrozen(pkgWith({ onlyBuiltDependencies: ['esbuild', 'argon2', 'better-sqlite3'] }));
  check('F8 same names, other order → no error', f8.length === 0, JSON.stringify(f8));

  const f9 = checkFrozen(pkgWith({ onlyBuiltDependencies: [...ALLOWED_BUILDS] }, 'pnpm@11.0.0'));
  check('F9 packageManager pnpm@11 → error (field no longer read)', f9.some((e) => /only pnpm 9\/10 read/.test(e)), JSON.stringify(f9));
  const f9b = checkFrozen(pkgWith({ onlyBuiltDependencies: [...ALLOWED_BUILDS] }, null));
  check('F9b packageManager absent → error', f9b.some((e) => /packageManager/.test(e)), JSON.stringify(f9b));
  check('F9c pnpm@10.x accepted', checkFrozen(pkgWith({ onlyBuiltDependencies: [...ALLOWED_BUILDS] }, 'pnpm@10.4.1')).length === 0);

  // ---------------------------------------------------------------- R: review
  const base = [...ALLOWED_BUILDS];
  const grown = [...ALLOWED_BUILDS, 'core-js'];
  check('R0 unchanged → ok', checkReview(base, [...base].reverse()).ok && !checkReview(base, [...base].reverse()).changed);
  const r1 = checkReview(base, grown, ['security'], 'Closes t_x');
  check('R1 changed without mark → fail', r1.changed && !r1.ok, r1.message);
  check('R2 changed + label → ok', checkReview(base, grown, ['deps', REVIEW_MARK]).ok);
  check('R3 changed + body mention → ok', checkReview(base, grown, [], `Adds core-js. ${REVIEW_MARK}: approved on t_x.`).ok);
  check('R4 near-miss label → fail', !checkReview(base, grown, ['ADR-013 review', 'ADR-013 §5'], 'ADR-013').ok);
  check('R5 list removed → changed, fail', !checkReview(base, undefined).ok);

  const baseFile = join(work, 'base-package.json');
  writeFileSync(baseFile, JSON.stringify(pkgWith({ onlyBuiltDependencies: base })));
  const headGrown = tempRoot('r6', pkgWith({ onlyBuiltDependencies: grown }));
  const r6 = cli([`--root=${headGrown}`, `--pr-review=${baseFile}`], { PR_LABELS: '["deps"]', PR_BODY: 'no mark' });
  check('R6a CLI changed list, no mark → exit 1 + ::error', r6.code === 1 && /::error .*neither the label nor the mention/.test(r6.out), r6.out);
  const r6b = cli([`--root=${ROOT}`, `--pr-review=${baseFile}`], { PR_LABELS: '[]', PR_BODY: '' });
  check('R6b CLI unchanged list → exit 0', r6b.code === 0 && /allow-list unchanged/.test(r6b.out), r6b.out);
  const r6c = cli([`--root=${ROOT}`, `--pr-review=${join(work, 'absent.json')}`]);
  check('R6c CLI unreadable base → exit 2', r6c.code === 2, r6c.out);
  // R6d/R6e pin the CLI env wiring: a changed list passes only if $PR_BODY / $PR_LABELS
  // actually reach checkReview (kills the mutants `PR_BODY || ''` → `''` and `labels` → `[]`).
  // The head is the repository root, so the frozen check passes and the exit code depends on
  // the review alone; the base has a shorter list, so the PR "changes" the list.
  const shrunkBase = join(work, 'base-shrunk-package.json');
  writeFileSync(shrunkBase, JSON.stringify(pkgWith({ onlyBuiltDependencies: base.slice(1) })));
  const r6d = cli([`--root=${ROOT}`, `--pr-review=${shrunkBase}`], { PR_LABELS: '["deps"]', PR_BODY: `Adds argon2. ${REVIEW_MARK}: approved on t_x.` });
  check('R6d CLI changed list + mention in PR_BODY → exit 0 + PASS review', r6d.code === 0 && /PASS review: .*review marked by PR body/.test(r6d.out), r6d.out);
  const r6e = cli([`--root=${ROOT}`, `--pr-review=${shrunkBase}`], { PR_LABELS: JSON.stringify(['deps', REVIEW_MARK]), PR_BODY: 'no mark' });
  check('R6e CLI changed list + label in PR_LABELS → exit 0 + PASS review', r6e.code === 0 && /PASS review: .*review marked by label/.test(r6e.out), r6e.out);

  // ---------------------------------------------------------------- I: installed
  const iroot = tempRoot('i0', pkgWith({ onlyBuiltDependencies: [...ALLOWED_BUILDS] }));
  const mk = (entry, name, scripts, gyp = false) => {
    const d = join(iroot, 'node_modules', '.pnpm', entry, 'node_modules', name);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'package.json'), JSON.stringify({ name, version: '1.0.0', scripts }));
    if (gyp) writeFileSync(join(d, 'binding.gyp'), '{}');
  };
  mk('argon2@1.0.0', 'argon2', { install: 'node-gyp-build' });
  mk('better-sqlite3@1.0.0', 'better-sqlite3', {}, true);
  mk('esbuild@1.0.0', 'esbuild', { postinstall: 'node install.js' });
  mk('core-js@1.0.0', 'core-js', { postinstall: 'node postinstall' });
  mk('@scope+native@1.0.0', '@scope/native', { preinstall: 'x' });
  mk('plain@1.0.0', 'plain', { test: 'vitest' });
  const i0 = cli([`--root=${iroot}`, '--installed']);
  check(
    'I0 verdicts: allowed run, others skipped, binding.gyp counted, plain ignored',
    i0.code === 0 &&
      /argon2@1\.0\.0 \[install\] → ALLOWED/.test(i0.out) &&
      /better-sqlite3@1\.0\.0 \[binding\.gyp\] → ALLOWED/.test(i0.out) &&
      /core-js@1\.0\.0 \[postinstall\] → SKIPPED/.test(i0.out) &&
      /@scope\/native@1\.0\.0 \[preinstall\] → SKIPPED/.test(i0.out) &&
      !/plain@/.test(i0.out),
    i0.out,
  );
  rmSync(join(iroot, 'node_modules', '.pnpm', 'esbuild@1.0.0'), { recursive: true });
  const i1 = cli([`--root=${iroot}`, '--installed']);
  check('I1 stale allow-list entry → exit 1', i1.code === 1 && /stale entries .*esbuild/.test(i1.out), i1.out);

  // ---------------------------------------------------------------- P: real pnpm
  if (NO_PNPM) {
    console.log('SKIP P* (real pnpm) — --no-pnpm');
  } else {
    const ver = spawnSync('pnpm', ['--version'], { encoding: 'utf8' });
    check('P- pnpm available', ver.status === 0, ver.stderr);
    console.log(`pnpm ${String(ver.stdout).trim()}`);

    const probes = join(work, 'probes');
    const makeProbe = (name, scripts) => {
      const src = join(probes, name, 'package');
      mkdirSync(src, { recursive: true });
      writeFileSync(
        join(src, 'mark.js'),
        "const { writeFileSync } = require('node:fs');\n" +
          "const { join } = require('node:path');\n" +
          "writeFileSync(join(process.env.HOOK_PROBE_OUT, process.argv[2] + '.' + process.argv[3]), 'ran\\n');\n",
      );
      writeFileSync(join(src, 'package.json'), JSON.stringify({ name, version: '0.0.0-probe', license: 'MIT', scripts }));
      const tgz = join(probes, `${name}.tgz`);
      const t = spawnSync('tar', ['-czf', tgz, '-C', join(probes, name), 'package'], { encoding: 'utf8' });
      if (t.status !== 0) throw new Error(`tar failed: ${t.stderr}`);
      return tgz;
    };
    const fakeEsbuild = makeProbe('esbuild', { postinstall: 'node mark.js esbuild postinstall' });
    const outsider = makeProbe('pm-hook-probe', {
      preinstall: 'node mark.js pm-hook-probe preinstall',
      install: 'node mark.js pm-hook-probe install',
      postinstall: 'node mark.js pm-hook-probe postinstall',
    });

    const runPnpm = (label, pnpmField) => {
      const proj = join(work, `p-${label}`);
      const out = join(work, `out-${label}`);
      mkdirSync(proj, { recursive: true });
      mkdirSync(out, { recursive: true });
      writeFileSync(
        join(proj, 'package.json'),
        JSON.stringify({
          name: `probe-${label}`,
          private: true,
          // Same pnpm as the repository: a newer global pnpm switches to it.
          packageManager: rootPkg.packageManager,
          dependencies: { esbuild: `file:${fakeEsbuild}`, 'pm-hook-probe': `file:${outsider}` },
          ...(pnpmField ? { pnpm: pnpmField } : {}),
        }),
      );
      const r = spawnSync(
        'pnpm',
        [
          'install',
          '--no-frozen-lockfile',
          '--offline',
          `--store-dir=${join(work, `store-${label}`)}`,
          `--config.cache-dir=${join(work, `cache-${label}`)}`,
          '--config.side-effects-cache=false',
          '--reporter=append-only',
        ],
        { cwd: proj, encoding: 'utf8', env: { ...process.env, HOOK_PROBE_OUT: out, CI: 'true' } },
      );
      const log = `${r.stdout}${r.stderr}`;
      const markers = readdirSync(out).sort();
      console.log(`--- pnpm install (${label}) exit=${r.status} markers=${JSON.stringify(markers)}`);
      for (const line of log.split('\n').filter((l) => /probe|esbuild|postinstall|preinstall|install:|Done|ERR/i.test(l))) {
        console.log(`    ${line}`);
      }
      return { code: r.status, markers, log };
    };

    const all = ['esbuild.postinstall', 'pm-hook-probe.install', 'pm-hook-probe.postinstall', 'pm-hook-probe.preinstall'];
    const p0 = runPnpm('control-no-list', null);
    check('P0 control: without the list every hook runs (probe is live)', p0.code === 0 && JSON.stringify(p0.markers) === JSON.stringify(all), p0.log);

    const p1 = runPnpm('root-list', { onlyBuiltDependencies: listOf(rootPkg) });
    check('P1a with the root allow-list: install succeeds', p1.code === 0, p1.log);
    check('P1b allow-listed name (esbuild) still runs its hook', p1.markers.includes('esbuild.postinstall'), JSON.stringify(p1.markers));
    check(
      'P1c pm-hook-probe (not listed): preinstall/install/postinstall all skipped',
      !p1.markers.some((m) => m.startsWith('pm-hook-probe.')),
      JSON.stringify(p1.markers),
    );
    check('P1d pm-hook-probe is still installed (only its scripts are skipped)', existsSync(join(work, 'p-root-list', 'node_modules', 'pm-hook-probe', 'package.json')));
    check(
      'P1e pnpm reports the skipped build by name',
      /build scripts that were ignored: pm-hook-probe/.test(p1.log) && !/ignored: .*esbuild/.test(p1.log),
      p1.log,
    );

    const p2 = runPnpm('listed', { onlyBuiltDependencies: [...(listOf(rootPkg) ?? []), 'pm-hook-probe'] });
    check('P2 once listed, pm-hook-probe hooks run', p2.code === 0 && JSON.stringify(p2.markers) === JSON.stringify(all), JSON.stringify(p2.markers));
  }
} catch (e) {
  failed += 1;
  console.log(`FAIL unexpected error: ${e.stack || e}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
