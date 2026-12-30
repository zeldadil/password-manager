#!/usr/bin/env node
// t_4e9bf9e5 repro helper: copy a Playwright JSON report with every test of one
// project removed (simulates "the web-webkit engine did not run at all").
// Usage: node drop-project.mjs <in.json> <out.json> <projectName>
import { readFileSync, writeFileSync } from 'node:fs';

const [input, output, project] = process.argv.slice(2);
if (!input || !output || !project) {
  console.error('usage: drop-project.mjs <in.json> <out.json> <projectName>');
  process.exit(2);
}
const report = JSON.parse(readFileSync(input, 'utf8'));
let removed = 0;
function walk(suite) {
  for (const s of suite.suites ?? []) walk(s);
  for (const spec of suite.specs ?? []) {
    const before = (spec.tests ?? []).length;
    spec.tests = (spec.tests ?? []).filter((t) => t.projectName !== project);
    removed += before - spec.tests.length;
  }
  if (suite.specs) suite.specs = suite.specs.filter((spec) => spec.tests.length > 0);
}
walk(report);
writeFileSync(output, JSON.stringify(report));
console.log(`removed ${removed} test(s) of project ${project}`);
