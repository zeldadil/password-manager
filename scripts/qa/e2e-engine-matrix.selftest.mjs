#!/usr/bin/env node
/**
 * e2e-engine-matrix.selftest.mjs — QA-002c (t_c3b98d8e) non-vacuity proof for
 * scripts/qa/e2e-engine-matrix.mjs.
 *
 * Builds synthetic Playwright JSON reports (both shapes Playwright emits: one spec per
 * project, and one spec carrying a test per project) and asserts that every rule fires
 * on the engine it should — and only there — while compliant controls stay PASS:
 *
 *   C0  clean 6-project matrix (control)                       → all PASS, exit 0
 *   C1  webkit projects absent                                 → M1 on webkit + web-webkit only
 *   C2  one test missing on web-webkit (testIgnore per engine) → M2 on web-webkit only
 *   C3  unexpected failure on web-firefox                      → M3 on web-firefox only
 *   C4  flaky on chromium                                      → M3 on chromium only
 *   C5  silent per-engine skip on web-webkit                   → M4 on web-webkit only
 *   C6  per-engine skip WITH engine-limitation annotation      → PASS, limitation listed (control)
 *   C7  engine-limitation annotation without justification     → M4
 *   C8  skipped on every engine, no card id                    → M5 on the 3 web projects
 *   C9  skipped on every engine, card id in title (fixme)      → PASS (control, like t_f584f2cc)
 *   C10 every web-webkit test skipped (annotated)              → M6 on web-webkit
 *   C11 test.fail() on web-webkit only                         → M7 on web-webkit only
 *   C12 test.fail() on every engine (pinned defect)            → PASS (control)
 *   C13 single-spec shape (one spec, test per project)         → same verdicts as C0/C5
 *   C15 web-webkit absent + skipped (card id) on every present engine
 *                                                              → M1/M2 on web-webkit only,
 *       web-chromium/web-firefox PASS (t_4e9bf9e5); no card id → M5 (not M4) there;
 *       skipped on one present engine only → still M4
 *   C14 CLI: missing report → exit 2; failing report → exit 1 with ::error per failing
 *       engine and a Markdown table of 6 rows in $GITHUB_STEP_SUMMARY; clean → exit 0
 *
 * Exit 0 = all cases pass · 1 = at least one case failed.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PROJECTS, evaluate, renderMarkdown } from './e2e-engine-matrix.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CHECK = join(HERE, 'e2e-engine-matrix.mjs');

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

// ------------------------------------------------------------------ fixtures
const ENGINE_TESTS = [
  { file: 'smoke.spec.ts', line: 19, title: 'matrix engine launches and renders a DOM' },
  { file: 'argon2id-conformance.spec.ts', line: 120, title: 'pinned library version' },
];
const WEB_TESTS = [
  { file: 'web/vault.spec.ts', line: 10, title: 'register → unlock → reveal' },
  { file: 'web/tags.spec.ts', line: 30, title: 'tag create → assign' },
  { file: 'web/tags.spec.ts', line: 60, title: 'the Tags screen shows a tag right after it is assigned' },
];

/** One test result for a project; `over` overrides status/expectedStatus/annotations. */
function mkTest(projectName, over = {}) {
  const expectedStatus = over.expectedStatus ?? 'passed';
  const status = over.status ?? 'expected';
  const resultStatus = over.resultStatus ?? (status === 'skipped' ? 'skipped' : expectedStatus === 'failed' ? 'failed' : 'passed');
  return { projectName, expectedStatus, status, annotations: over.annotations ?? [], results: [{ status: resultStatus }] };
}

/**
 * Builds a report in the "one spec per project" shape (what this repo's config produces).
 * `tweak(project, testDef)` returns overrides, or null to drop that test for that project.
 */
function buildReport({ projects = DEFAULT_PROJECTS, tweak = () => ({}), shape = 'per-project' } = {}) {
  const suitesByFile = new Map();
  const defsFor = (p) => (p.startsWith('web-') ? WEB_TESTS : ENGINE_TESTS);
  const add = (def, tests) => {
    if (!suitesByFile.has(def.file)) suitesByFile.set(def.file, { title: def.file, file: def.file, specs: [], suites: [] });
    suitesByFile.get(def.file).specs.push({ title: def.title, file: def.file, line: def.line, column: 5, tests });
  };
  if (shape === 'per-project') {
    for (const p of projects) for (const def of defsFor(p)) {
      const over = tweak(p, def);
      if (over === null) continue;
      add(def, [mkTest(p, over)]);
    }
  } else {
    const allDefs = [...ENGINE_TESTS, ...WEB_TESTS];
    for (const def of allDefs) {
      const tests = [];
      for (const p of projects) {
        if (!defsFor(p).includes(def)) continue;
        const over = tweak(p, def);
        if (over === null) continue;
        tests.push(mkTest(p, over));
      }
      if (tests.length) add(def, tests);
    }
  }
  return { config: {}, suites: [...suitesByFile.values()], stats: {} };
}

const verdicts = (res) => Object.fromEntries(Object.entries(res.projects).map(([k, v]) => [k, v.verdict]));
const failing = (res) => Object.entries(res.projects).filter(([, v]) => v.verdict === 'FAIL').map(([k]) => k).sort();
const rules = (res) => [...new Set(res.violations.map((v) => v.rule))].sort();
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const LIMIT = { type: 'engine-limitation', description: 'WebKit raises no securitypolicyviolation for wasm-eval (console only)' };

// ------------------------------------------------------------------ cases
{
  const r = evaluate(buildReport());
  check('C0 clean matrix: every project PASS', failing(r).length === 0 && r.violations.length === 0, JSON.stringify(verdicts(r)));
  check('C0 clean matrix: counts per project', r.projects['web-webkit'].total === 3 && r.projects.webkit.passed === 2);
}
{
  const r = evaluate(buildReport({ projects: DEFAULT_PROJECTS.filter((p) => !p.endsWith('webkit')) }));
  // M2 fires too (every test runs on chromium/firefox and not on webkit) — both name webkit only.
  const m1 = r.violations.filter((v) => v.rule === 'M1_PROJECT_MISSING').map((v) => v.project).sort();
  check('C1 webkit absent → M1 on webkit + web-webkit only', eq(failing(r), ['web-webkit', 'webkit']) && eq(m1, ['web-webkit', 'webkit']) && r.violations.every((v) => v.project.endsWith('webkit')), JSON.stringify(r.violations));
}
{
  const r = evaluate(buildReport({ tweak: (p, d) => (p === 'web-webkit' && d.line === 60 ? null : {}) }));
  check('C2 test missing on web-webkit → M2 on web-webkit only', eq(failing(r), ['web-webkit']) && eq(rules(r), ['M2_TEST_SET_DIVERGES']), JSON.stringify(r.violations));
}
{
  const r = evaluate(buildReport({ tweak: (p, d) => (p === 'web-firefox' && d.line === 10 ? { status: 'unexpected', resultStatus: 'failed' } : {}) }));
  check('C3 unexpected on web-firefox → M3 on web-firefox only', eq(failing(r), ['web-firefox']) && eq(rules(r), ['M3_UNEXPECTED']), JSON.stringify(r.violations));
}
{
  const r = evaluate(buildReport({ tweak: (p, d) => (p === 'chromium' && d.line === 19 ? { status: 'flaky' } : {}) }));
  check('C4 flaky on chromium → M3 on chromium only', eq(failing(r), ['chromium']) && eq(rules(r), ['M3_UNEXPECTED']), JSON.stringify(r.violations));
}
{
  const r = evaluate(buildReport({ tweak: (p, d) => (p === 'web-webkit' && d.line === 30 ? { status: 'skipped', expectedStatus: 'skipped', annotations: [{ type: 'skip' }] } : {}) }));
  check('C5 silent skip on web-webkit → M4 on web-webkit only', eq(failing(r), ['web-webkit']) && eq(rules(r), ['M4_ENGINE_SKIP']), JSON.stringify(r.violations));
}
{
  const r = evaluate(buildReport({ tweak: (p, d) => (p === 'web-webkit' && d.line === 30 ? { status: 'skipped', expectedStatus: 'skipped', annotations: [{ type: 'skip' }, LIMIT] } : {}) }));
  check('C6 annotated per-engine skip → PASS (control)', failing(r).length === 0, JSON.stringify(r.violations));
  check('C6 annotated per-engine skip → listed as limitation', r.limitations.length === 1 && r.limitations[0].project === 'web-webkit');
  check('C6 limitation rendered in the Markdown summary', renderMarkdown(r).includes('Known engine limitations') && renderMarkdown(r).includes(LIMIT.description));
}
{
  const r = evaluate(buildReport({ tweak: (p, d) => (p === 'web-webkit' && d.line === 30 ? { status: 'skipped', expectedStatus: 'skipped', annotations: [{ type: 'engine-limitation', description: ' ' }] } : {}) }));
  check('C7 limitation without justification → M4', eq(failing(r), ['web-webkit']) && eq(rules(r), ['M4_ENGINE_SKIP']), JSON.stringify(r.violations));
}
{
  const r = evaluate(buildReport({ tweak: (p, d) => (p.startsWith('web-') && d.line === 60 ? { status: 'skipped', expectedStatus: 'skipped', annotations: [{ type: 'fixme' }] } : {}) }));
  check('C8 skipped everywhere, no card id → M5 on the 3 web projects', eq(failing(r), ['web-chromium', 'web-firefox', 'web-webkit']) && eq(rules(r), ['M5_SKIP_UNTRACKED']), JSON.stringify(r.violations));
}
{
  const saved = WEB_TESTS[2].title;
  WEB_TESTS[2].title = 'filter the vault by tag (t_f584f2cc)';
  const r = evaluate(buildReport({ tweak: (p, d) => (p.startsWith('web-') && d.line === 60 ? { status: 'skipped', expectedStatus: 'skipped', annotations: [{ type: 'fixme' }] } : {}) }));
  WEB_TESTS[2].title = saved;
  check('C9 skipped everywhere with card id → PASS (control)', failing(r).length === 0, JSON.stringify(r.violations));
  const r2 = evaluate(buildReport({ tweak: (p, d) => (p.startsWith('web-') && d.line === 60 ? { status: 'skipped', expectedStatus: 'skipped', annotations: [{ type: 'skip', description: 'blocked by t_0123abcd' }] } : {}) }));
  check('C9 skipped everywhere with card id in the annotation → PASS (control)', failing(r2).length === 0, JSON.stringify(r2.violations));
}
{
  const r = evaluate(buildReport({ tweak: (p) => (p === 'web-webkit' ? { status: 'skipped', expectedStatus: 'skipped', annotations: [LIMIT] } : {}) }));
  check('C10 every web-webkit test skipped → M6 on web-webkit (a skipped engine is not a pass)', eq(failing(r), ['web-webkit']) && rules(r).includes('M6_ENGINE_NOT_EXERCISED'), JSON.stringify(r.violations));
}
{
  const r = evaluate(buildReport({ tweak: (p, d) => (p === 'web-webkit' && d.line === 60 ? { expectedStatus: 'failed' } : {}) }));
  check('C11 test.fail() on web-webkit only → M7 on web-webkit only', eq(failing(r), ['web-webkit']) && eq(rules(r), ['M7_EXPECTED_FAIL_DIVERGES']), JSON.stringify(r.violations));
  const r2 = evaluate(buildReport({ tweak: (p, d) => (p === 'web-webkit' && d.line === 60 ? { expectedStatus: 'failed', annotations: [LIMIT] } : {}) }));
  check('C11 annotated per-engine test.fail() → PASS (control)', failing(r2).length === 0 && r2.limitations.length === 1, JSON.stringify(r2.violations));
  // Engine that never reached the test body (browser failed to launch): its test is
  // `unexpected` with expectedStatus 'passed' — only that engine fails (M3), the
  // engines that hold the shared test.fail() pin are not blamed (seen on a real local run).
  const r3 = evaluate(buildReport({ tweak: (p, d) => (p.startsWith('web-') && d.line === 60 ? (p === 'web-webkit' ? { status: 'unexpected', resultStatus: 'failed' } : { expectedStatus: 'failed' }) : {}) }));
  check('C11 launch failure on web-webkit + shared test.fail() → M3 on web-webkit only', eq(failing(r3), ['web-webkit']) && eq(rules(r3), ['M3_UNEXPECTED']), JSON.stringify(r3.violations));
}
{
  const r = evaluate(buildReport({ tweak: (p, d) => (p.startsWith('web-') && d.line === 60 ? { expectedStatus: 'failed' } : {}) }));
  check('C12 test.fail() on every engine → PASS (control)', failing(r).length === 0 && r.projects['web-chromium'].expectedFail === 1, JSON.stringify(r.violations));
}
{
  const r = evaluate(buildReport({ shape: 'single-spec' }));
  check('C13 single-spec shape, clean → all PASS', failing(r).length === 0 && r.projects['web-firefox'].total === 3, JSON.stringify(r.violations));
  const r2 = evaluate(buildReport({ shape: 'single-spec', tweak: (p, d) => (p === 'web-webkit' && d.line === 30 ? { status: 'skipped', expectedStatus: 'skipped' } : {}) }));
  check('C13 single-spec shape, silent skip → M4 on web-webkit only', eq(failing(r2), ['web-webkit']) && eq(rules(r2), ['M4_ENGINE_SKIP']), JSON.stringify(r2.violations));
  const r3 = evaluate(buildReport({ shape: 'single-spec', tweak: (p, d) => (p === 'webkit' && d.line === 19 ? null : {}) }));
  check('C13 single-spec shape, test missing on webkit → M2 on webkit only', eq(failing(r3), ['webkit']) && eq(rules(r3), ['M2_TEST_SET_DIVERGES']), JSON.stringify(r3.violations));
}
{
  // t_4e9bf9e5: one engine of the family is absent; a test is skipped on every engine
  // that IS present. It is judged by M5 (card-id rule) on the present engines, never by
  // M4 — the absent engine is reported through M1/M2 on that engine only.
  // Reproduced on the real report.json of CI run 52770570205 with web-webkit removed.
  const saved = WEB_TESTS[2].title;
  const noWebkit = DEFAULT_PROJECTS.filter((p) => p !== 'web-webkit');
  const skipLine60 = (p, d) => (p.startsWith('web-') && d.line === 60 ? { status: 'skipped', expectedStatus: 'skipped', annotations: [{ type: 'fixme' }] } : {});
  const rulesOn = (res, project) => [...new Set(res.violations.filter((v) => v.project === project).map((v) => v.rule))].sort();
  WEB_TESTS[2].title = 'filter the vault by tag (t_f584f2cc)';
  try {
    const r = evaluate(buildReport({ projects: noWebkit, tweak: skipLine60 }), DEFAULT_PROJECTS);
    check('C15 web-webkit absent + skipped with card id on the present engines → web-webkit FAIL, web-chromium/web-firefox PASS', eq(failing(r), ['web-webkit']) && r.projects['web-chromium'].verdict === 'PASS' && r.projects['web-firefox'].verdict === 'PASS', JSON.stringify(r.violations.filter((v) => v.rule !== 'M2_TEST_SET_DIVERGES')));
    check('C15 web-webkit absent → web-webkit named only by M1/M2', eq(rulesOn(r, 'web-webkit'), ['M1_PROJECT_MISSING', 'M2_TEST_SET_DIVERGES']) && r.violations.every((v) => v.project === 'web-webkit'), JSON.stringify(r.violations.filter((v) => v.rule !== 'M2_TEST_SET_DIVERGES')));
    const r2 = evaluate(buildReport({ shape: 'single-spec', projects: noWebkit, tweak: skipLine60 }), DEFAULT_PROJECTS);
    check('C15 single-spec shape, same scenario → same verdicts', eq(failing(r2), ['web-webkit']) && eq(rulesOn(r2, 'web-webkit'), ['M1_PROJECT_MISSING', 'M2_TEST_SET_DIVERGES']), JSON.stringify(r2.violations.filter((v) => v.rule !== 'M2_TEST_SET_DIVERGES')));
    // Same shape one level down: the engine is present but this one test is missing on it (testIgnore).
    const r3 = evaluate(buildReport({ tweak: (p, d) => (p === 'web-webkit' && d.line === 60 ? null : skipLine60(p, d)) }));
    check('C15 test missing on web-webkit + skipped with card id elsewhere → M2 on web-webkit only', eq(failing(r3), ['web-webkit']) && eq(rules(r3), ['M2_TEST_SET_DIVERGES']), JSON.stringify(r3.violations));
  } finally {
    WEB_TESTS[2].title = saved;
  }
  // Anti-degradation: the M5 path still demands a card id when an engine is absent …
  const r4 = evaluate(buildReport({ projects: noWebkit, tweak: skipLine60 }), DEFAULT_PROJECTS);
  check('C15 web-webkit absent + skipped on the present engines WITHOUT card id → M5 (not M4) on web-chromium/web-firefox', eq(failing(r4), ['web-chromium', 'web-firefox', 'web-webkit']) && eq(rulesOn(r4, 'web-chromium'), ['M5_SKIP_UNTRACKED']) && eq(rulesOn(r4, 'web-firefox'), ['M5_SKIP_UNTRACKED']) && eq(rulesOn(r4, 'web-webkit'), ['M1_PROJECT_MISSING', 'M2_TEST_SET_DIVERGES']), JSON.stringify(r4.violations.filter((v) => v.rule !== 'M2_TEST_SET_DIVERGES')));
  // … and a skip on SOME of the present engines is still a per-engine skip (M4).
  const r5 = evaluate(buildReport({ projects: noWebkit, tweak: (p, d) => (p === 'web-chromium' && d.line === 60 ? { status: 'skipped', expectedStatus: 'skipped', annotations: [{ type: 'skip', description: 'see t_f584f2cc' }] } : {}) }), DEFAULT_PROJECTS);
  check('C15 web-webkit absent + skipped on web-chromium only → M4 on web-chromium, web-firefox PASS', eq(failing(r5), ['web-chromium', 'web-webkit']) && eq(rulesOn(r5, 'web-chromium'), ['M4_ENGINE_SKIP']) && r5.projects['web-firefox'].verdict === 'PASS', JSON.stringify(r5.violations.filter((v) => v.rule !== 'M2_TEST_SET_DIVERGES')));
}

// ------------------------------------------------------------------ CLI
const dir = mkdtempSync(join(tmpdir(), 'e2e-engine-matrix-'));
try {
  const run = (args, env = {}) => spawnSync(process.execPath, [CHECK, ...args], { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '', GITHUB_STEP_SUMMARY: '', ...env } });
  const missing = run(['--report', join(dir, 'nope.json'), '--json-out', join(dir, 'x.json')]);
  check('C14 missing report → exit 2', missing.status === 2, `status ${missing.status} ${missing.stderr}`);
  const bad = run(['--bogus']);
  check('C14 unknown option → exit 2', bad.status === 2, `status ${bad.status}`);

  const failingReport = join(dir, 'failing.json');
  writeFileSync(failingReport, JSON.stringify(buildReport({ projects: DEFAULT_PROJECTS.filter((p) => p !== 'web-webkit') })));
  const summary = join(dir, 'summary.md');
  const f = run(['--report', failingReport, '--json-out', join(dir, 'f.json')], { GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary });
  check('C14 failing report → exit 1', f.status === 1, `status ${f.status}\n${f.stdout}${f.stderr}`);
  check('C14 ::error annotation for the failing engine', /::error title=e2e web-webkit: FAIL::/.test(f.stdout), f.stdout);
  check('C14 ::notice annotation for each passing engine', (f.stdout.match(/::notice title=e2e [a-z-]+: PASS::/g) ?? []).length === 5, f.stdout);
  const md = readFileSync(summary, 'utf8');
  const rows = md.split('\n').filter((l) => /^\| `[a-z-]+` \|/.test(l));
  check('C14 step summary: one row per project (6)', rows.length === 6, md);
  check('C14 step summary: web-webkit row is FAIL', rows.some((l) => l.startsWith('| `web-webkit`') && l.includes('FAIL')), md);
  const json = JSON.parse(readFileSync(join(dir, 'f.json'), 'utf8'));
  check('C14 JSON summary written with per-project verdicts', json.projects['web-webkit'].verdict === 'FAIL' && json.projects.webkit.verdict === 'PASS');

  const okReport = join(dir, 'ok.json');
  writeFileSync(okReport, JSON.stringify(buildReport()));
  const ok = run(['--report', okReport, '--json-out', join(dir, 'ok-out.json')]);
  check('C14 clean report → exit 0', ok.status === 0 && /engine matrix: PASS \(6 projects\)/.test(ok.stdout), `status ${ok.status}\n${ok.stdout}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
