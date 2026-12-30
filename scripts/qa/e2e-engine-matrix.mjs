#!/usr/bin/env node
/**
 * e2e-engine-matrix.mjs — QA-002c (t_c3b98d8e) per-engine verdict for the Playwright run.
 *
 * Reads the Playwright JSON report (test-results/report.json, written by the `json`
 * reporter in playwright.config.ts) and gives each browser engine its OWN verdict.
 * `playwright test` exits 0 whenever no test is `unexpected`, so on its own it cannot
 * tell "WebKit passed" from "WebKit did not run" or "WebKit skipped half the suite".
 * This check closes that gap:
 *
 *   M1 PROJECT_MISSING     a required project has no test in the report (engine not run,
 *                          filtered out by --project/--grep, or the config lost it)
 *   M2 TEST_SET_DIVERGES   inside a family (`chromium`/`firefox`/`webkit`, or
 *                          `web-chromium`/`web-firefox`/`web-webkit`) a test exists on
 *                          some engines and not on the others (testIgnore/grep per engine)
 *   M3 UNEXPECTED          a test failed unexpectedly, or is flaky (retries are 0, so a
 *                          `flaky` status means the config changed — still a failure)
 *   M4 ENGINE_SKIP         a test is skipped on some engines of a family but runs on the
 *                          others, without an `engine-limitation` annotation that carries
 *                          a justification (no silent per-engine `test.skip`)
 *   M5 SKIP_UNTRACKED      a test is skipped on every engine where it exists without a
 *                          card id (t_xxxxxxxx) in its title or in a skip/fixme annotation
 *                          (an engine where the test is absent is M1/M2, never M4/M5)
 *   M6 ENGINE_NOT_EXERCISED a required project ran no test at all (every test skipped)
 *   M7 EXPECTED_FAIL_DIVERGES a test is pinned with `test.fail()` on some engines of a
 *                          family only, without an `engine-limitation` annotation
 *
 * A skipped engine is never counted as a pass: an engine's verdict is PASS only when it
 * has tests, at least one of them executed, none is unexpected/flaky, and none of the
 * rules above names it.
 *
 * Output: one line per project on stdout; a Markdown table appended to
 * $GITHUB_STEP_SUMMARY (the run page linked from the PR checks); one workflow
 * annotation per engine when GITHUB_ACTIONS is set (`::notice` / `::error`, shown on
 * the PR's checks); a JSON summary written next to the report (--json-out).
 *
 * Usage:
 *   node scripts/qa/e2e-engine-matrix.mjs [--report test-results/report.json]
 *        [--projects chromium,firefox,webkit,web-chromium,web-firefox,web-webkit]
 *        [--json-out test-results/engine-matrix.json] [--no-summary]
 * Exit 0 = every required engine PASS · 1 = at least one FAIL · 2 = usage / unreadable report.
 */

import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const ENGINES = ['chromium', 'firefox', 'webkit'];
export const DEFAULT_PROJECTS = ['chromium', 'firefox', 'webkit', 'web-chromium', 'web-firefox', 'web-webkit'];
export const LIMITATION_ANNOTATION = 'engine-limitation';
const CARD_RE = /\bt_[0-9a-f]{8}\b/;

/** `web-webkit` → { family: 'web-', engine: 'webkit' }; `firefox` → { family: '', engine: 'firefox' }. */
export function splitProject(name) {
  for (const engine of ENGINES) {
    if (name === engine) return { family: '', engine };
    if (name.endsWith(`-${engine}`)) return { family: name.slice(0, -engine.length), engine };
  }
  return { family: null, engine: null };
}

function walkSpecs(suite, path, out) {
  for (const s of suite.suites ?? []) walkSpecs(s, s.title ? [...path, s.title] : path, out);
  for (const spec of suite.specs ?? []) out.push({ spec, path });
  return out;
}

function hasJustifiedLimitation(test) {
  return (test.annotations ?? []).some(
    (a) => a.type === LIMITATION_ANNOTATION && typeof a.description === 'string' && a.description.trim().length >= 10,
  );
}

function skipIsTracked(spec, tests) {
  if (CARD_RE.test(spec.title)) return true;
  return tests.some((t) =>
    (t.annotations ?? []).some((a) => ['skip', 'fixme'].includes(a.type) && CARD_RE.test(a.description ?? '')),
  );
}

/**
 * Pure evaluation of a parsed Playwright JSON report.
 * Returns { projects: {name: {...counts, verdict, reasons[]}}, violations[], limitations[], observations[] }.
 */
export function evaluate(report, requiredProjects = DEFAULT_PROJECTS) {
  const projects = {};
  for (const name of requiredProjects) {
    projects[name] = { total: 0, passed: 0, expectedFail: 0, skipped: 0, unexpected: 0, flaky: 0, reasons: [] };
  }
  const violations = [];
  const limitations = [];
  const observations = [];
  const flag = (rule, project, detail) => {
    violations.push({ rule, project, detail });
    if (projects[project]) projects[project].reasons.push(rule);
  };

  // family → set of required engines in that family
  const families = {};
  for (const name of requiredProjects) {
    const { family, engine } = splitProject(name);
    if (family === null) continue;
    (families[family] ??= new Set()).add(engine);
  }

  // Playwright emits one spec object per project when projects differ in config, or
  // one spec with several tests when they do not: group every test by its source
  // identity (file, line, column, describe path, title) so both shapes compare.
  const groups = new Map();
  for (const { spec, path } of walkSpecs(report, [], [])) {
    const key = JSON.stringify([spec.file, spec.line, spec.column, path.filter((p) => p !== spec.file), spec.title]);
    const g = groups.get(key) ?? { spec, path, tests: [] };
    g.tests.push(...(spec.tests ?? []));
    groups.set(key, g);
  }

  for (const { spec, path, tests: groupTests } of groups.values()) {
    const label = [spec.file, ...path.filter((p) => p !== spec.file), spec.title].join(' › ');
    const byFamily = {};
    for (const t of groupTests) {
      const p = projects[t.projectName];
      if (!p) continue; // project not required (e.g. a stub) — not judged
      p.total += 1;
      const last = (t.results ?? []).at(-1);
      if (t.status === 'skipped') p.skipped += 1;
      else if (t.status === 'unexpected') p.unexpected += 1;
      else if (t.status === 'flaky') p.flaky += 1;
      else if (t.status === 'expected' && t.expectedStatus === 'failed') p.expectedFail += 1;
      else if (t.status === 'expected') p.passed += 1;
      if (t.status === 'unexpected' || t.status === 'flaky') {
        flag('M3_UNEXPECTED', t.projectName, `${label} — status ${t.status} (last result ${last?.status ?? 'none'})`);
      }
      for (const a of t.annotations ?? []) {
        if (a.type === 'observed') observations.push({ project: t.projectName, test: label, description: a.description });
      }
      const { family, engine } = splitProject(t.projectName);
      ((byFamily[family] ??= {})[engine] = t);
    }

    for (const [family, perEngine] of Object.entries(byFamily)) {
      const required = families[family] ?? new Set();
      const present = Object.keys(perEngine);
      for (const engine of required) {
        if (!perEngine[engine]) {
          flag('M2_TEST_SET_DIVERGES', `${family}${engine}`, `${label} — runs on ${present.map((e) => family + e).join(', ')} but not on ${family}${engine}`);
        }
      }
      const tests = Object.values(perEngine);
      // M7: a `test.fail()` that holds on some engines only is an engine divergence too.
      // Compared only among engines where the test ended as expected: `test.fail()` is
      // declared in the test body, so an engine that crashed before the body (browser
      // failed to launch → `unexpected`, already M3) never declares it and must not make
      // the healthy engines look divergent.
      const settled = present.filter((e) => perEngine[e].status === 'expected');
      const failEngines = settled.filter((e) => perEngine[e].expectedStatus === 'failed');
      if (failEngines.length > 0 && failEngines.length < settled.length) {
        for (const e of failEngines) {
          const t = perEngine[e];
          if (hasJustifiedLimitation(t)) {
            const a = t.annotations.find((x) => x.type === LIMITATION_ANNOTATION);
            limitations.push({ project: `${family}${e}`, test: label, description: a.description });
          } else {
            flag('M7_EXPECTED_FAIL_DIVERGES', `${family}${e}`, `${label} — marked test.fail() on ${family}${e} only; add an '${LIMITATION_ANNOTATION}' annotation with the justification, or make the expectation engine-independent`);
          }
        }
      }
      const skippedEngines = present.filter((e) => perEngine[e].status === 'skipped');
      if (skippedEngines.length === 0) continue;
      // Skipped on every engine where the test EXISTS → M5 (card-id rule), even when a
      // required engine is absent: that engine is already named by M2 (and M1 when it
      // ran nothing). Comparing against required.size here made the healthy engines
      // fall into the M4 loop with an empty "runs on" list (t_4e9bf9e5).
      if (skippedEngines.length === present.length) {
        if (!skipIsTracked(spec, tests)) {
          for (const e of skippedEngines) flag('M5_SKIP_UNTRACKED', `${family}${e}`, `${label} — skipped on every engine where it exists (${present.map((x) => family + x).join(', ')}) with no card id (t_xxxxxxxx) in the title or skip/fixme annotation`);
        }
        continue;
      }
      for (const e of skippedEngines) {
        const t = perEngine[e];
        if (hasJustifiedLimitation(t)) {
          const a = t.annotations.find((x) => x.type === LIMITATION_ANNOTATION);
          limitations.push({ project: `${family}${e}`, test: label, description: a.description });
        } else {
          flag('M4_ENGINE_SKIP', `${family}${e}`, `${label} — skipped on ${family}${e} but runs on ${present.filter((x) => !skippedEngines.includes(x)).map((x) => family + x).join(', ')}; add an '${LIMITATION_ANNOTATION}' annotation with the justification, or fix the test`);
        }
      }
    }
  }

  for (const [name, p] of Object.entries(projects)) {
    if (p.total === 0) flag('M1_PROJECT_MISSING', name, `${name}: no test in the report (engine not run or filtered out)`);
    else if (p.total === p.skipped) flag('M6_ENGINE_NOT_EXERCISED', name, `${name}: all ${p.total} tests skipped`);
    p.verdict = p.reasons.length === 0 ? 'PASS' : 'FAIL';
    p.reasons = [...new Set(p.reasons)];
  }
  return { projects, violations, limitations, observations };
}

export function renderMarkdown(result, meta = {}) {
  const lines = [];
  lines.push('## E2E — per-engine verdict (QA-002c)');
  lines.push('');
  if (meta.report) lines.push(`Report: \`${meta.report}\``, '');
  lines.push('| Project | Engine | Verdict | Tests | Passed | Expected failures (`test.fail`) | Skipped | Unexpected | Flaky | Rules |');
  lines.push('|---|---|---|---:|---:|---:|---:|---:|---:|---|');
  for (const [name, p] of Object.entries(result.projects)) {
    const { engine } = splitProject(name);
    const icon = p.verdict === 'PASS' ? '✅ PASS' : '❌ FAIL';
    lines.push(`| \`${name}\` | ${engine ?? '?'} | ${icon} | ${p.total} | ${p.passed} | ${p.expectedFail} | ${p.skipped} | ${p.unexpected} | ${p.flaky} | ${p.reasons.join(', ') || '—'} |`);
  }
  if (result.violations.length) {
    lines.push('', '### Violations', '');
    for (const v of result.violations) lines.push(`- **${v.rule}** \`${v.project}\` — ${v.detail}`);
  }
  if (result.limitations.length) {
    lines.push('', '### Known engine limitations (annotated)', '');
    for (const l of result.limitations) lines.push(`- \`${l.project}\` ${l.test} — ${l.description}`);
  }
  if (result.observations.length) {
    lines.push('', '### Per-engine observations (`observed` annotations)', '');
    for (const o of result.observations) lines.push(`- \`${o.project}\` ${o.test} — \`${o.description}\``);
  }
  lines.push('');
  return lines.join('\n');
}

function parseArgs(argv) {
  const opts = { report: 'test-results/report.json', projects: DEFAULT_PROJECTS, jsonOut: 'test-results/engine-matrix.json', summary: true };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--report') opts.report = argv[++i];
    else if (a === '--projects') opts.projects = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--json-out') opts.jsonOut = argv[++i];
    else if (a === '--no-summary') opts.summary = false;
    else throw new Error(`unknown option ${a}`);
  }
  if (!opts.report || !opts.projects.length) throw new Error('--report and --projects need a value');
  for (const p of opts.projects) if (splitProject(p).family === null) throw new Error(`project "${p}" has no engine suffix (${ENGINES.join('/')})`);
  return opts;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`usage error: ${e.message}`);
    process.exit(2);
  }
  if (!existsSync(opts.report)) {
    console.error(`FAIL report not found: ${opts.report} — the E2E run produced no JSON report, so no engine has a verdict`);
    if (process.env.GITHUB_ACTIONS) console.log(`::error title=e2e engine matrix::no Playwright JSON report at ${opts.report}`);
    process.exit(2);
  }
  let report;
  try {
    report = JSON.parse(readFileSync(opts.report, 'utf8'));
  } catch (e) {
    console.error(`FAIL report unreadable: ${opts.report}: ${e.message}`);
    process.exit(2);
  }
  const result = evaluate(report, opts.projects);
  for (const [name, p] of Object.entries(result.projects)) {
    console.log(`${p.verdict} ${name}: ${p.total} tests, ${p.passed} passed, ${p.expectedFail} expected-fail, ${p.skipped} skipped, ${p.unexpected} unexpected, ${p.flaky} flaky${p.reasons.length ? ` — ${p.reasons.join(', ')}` : ''}`);
    if (process.env.GITHUB_ACTIONS) {
      const level = p.verdict === 'PASS' ? 'notice' : 'error';
      console.log(`::${level} title=e2e ${name}: ${p.verdict}::${p.total} tests, ${p.passed} passed, ${p.expectedFail} expected-fail, ${p.skipped} skipped, ${p.unexpected} unexpected${p.reasons.length ? ` (${p.reasons.join(', ')})` : ''}`);
    }
  }
  for (const v of result.violations) console.log(`  ${v.rule} ${v.project}: ${v.detail}`);
  for (const l of result.limitations) console.log(`  LIMITATION ${l.project}: ${l.test} — ${l.description}`);
  if (opts.jsonOut) writeFileSync(opts.jsonOut, `${JSON.stringify({ report: opts.report, ...result }, null, 2)}\n`);
  if (opts.summary && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, renderMarkdown(result, { report: opts.report }));
  const failed = Object.values(result.projects).filter((p) => p.verdict === 'FAIL').length;
  console.log(failed ? `engine matrix: FAIL (${failed} project(s))` : `engine matrix: PASS (${Object.keys(result.projects).length} projects)`);
  process.exit(failed ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
