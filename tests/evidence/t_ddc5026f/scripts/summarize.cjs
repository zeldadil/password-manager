// Per-file durations from the web-runs.sh logs (t_ddc5026f).
// Prints, for each series label prefix (branch-rest, branch-load, master-load),
// the median suite wall-clock (from runs.tsv) and each file's median/max ms.
// Usage (repo root): node tests/evidence/t_ddc5026f/scripts/summarize.cjs
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

const D = 'tests/evidence/t_ddc5026f/data';
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const series = (label) => label.replace(/-\d+$/, '');

const runs = readFileSync(join(D, 'runs.tsv'), 'utf8').trim().split('\n').map((l) => l.split('\t'));
const bySeries = {};
for (const [label, , rc, wall, la, tests] of runs) {
  const k = series(label);
  (bySeries[k] ??= { walls: [], rcs: [], las: [], tests: [] });
  bySeries[k].walls.push(Number(wall));
  bySeries[k].rcs.push(Number(rc));
  bySeries[k].las.push(la);
  bySeries[k].tests.push(tests.trim());
}

const files = {};
for (const log of readdirSync(D).filter((f) => f.endsWith('.log'))) {
  const k = series(log.replace(/-run-\d+\.log$/, ''));
  const txt = readFileSync(join(D, log), 'utf8').replace(/\x1b\[[0-9;]*m/g, '');
  for (const m of txt.matchAll(/^ [✓❯×] tests\/integration\/web\/(\S+) \(\d+ tests?(?:[^)]*)\) (\d+)ms/gm)) {
    ((files[k] ??= {})[m[1]] ??= []).push(Number(m[2]));
  }
}

for (const k of Object.keys(bySeries).sort()) {
  const s = bySeries[k];
  console.log(`\n## ${k}: ${s.walls.length} run(s), failed runs ${s.rcs.filter((r) => r !== 0).length}`);
  console.log(`suite wall-clock median ${median(s.walls).toFixed(1)} s (min ${Math.min(...s.walls).toFixed(1)}, max ${Math.max(...s.walls).toFixed(1)}); load avg 1m: ${s.las.join(', ')}`);
  console.log(`tests per run: ${s.tests.join(' | ')}`);
  for (const [f, xs] of Object.entries(files[k] ?? {}).sort()) {
    console.log(`  ${f.padEnd(62)} median ${String(median(xs)).padStart(6)} ms, max ${String(Math.max(...xs)).padStart(6)} ms`);
  }
}
