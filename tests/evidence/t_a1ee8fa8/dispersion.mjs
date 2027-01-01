#!/usr/bin/env node
// Dispersion of the large-vault perf samples (t_a1ee8fa8).
// Usage: node dispersion.mjs <label>=<log file> ...
// Reads every `QA-PERF {...}` line of the large-vault spec (tests large-*) and prints,
// per source label, engine and metric: n, min, median, p95 (nearest rank), max, and the
// per-run medians (one run = one QA-PERF line = the samples one test asserts on).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const METRICS = {
  'large-vault-load': ['vaultLoadMs', 'listFetchMs'],
  'large-search': ['searchMs', 'responseMs', 'debounceWindowMs'],
  'large-tag-filter': ['tagFilterMs', 'clickToFetchMs', 'fetchToShownMs'],
};

const sorted = (xs) => [...xs].sort((a, b) => a - b);
const median = (xs) => {
  const s = sorted(xs);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const p95 = (xs) => sorted(xs)[Math.max(0, Math.ceil(0.95 * xs.length) - 1)];

const table = new Map(); // key label|engine|test|metric -> {all:[], runMedians:[]}
for (const arg of process.argv.slice(2)) {
  const [label, file] = arg.split('=');
  const text = readFileSync(file, 'utf8');
  console.log(`source ${label}: ${file} sha256=${createHash('sha256').update(text).digest('hex')}`);
  for (const line of text.split('\n')) {
    const i = line.indexOf('QA-PERF {');
    if (i < 0) continue;
    const rec = JSON.parse(line.slice(i + 'QA-PERF '.length));
    const metrics = METRICS[rec.test];
    if (!metrics) continue;
    for (const m of metrics) {
      const k = `${label}|${rec.project}|${rec.test}|${m}`;
      const e = table.get(k) ?? { all: [], runMedians: [] };
      const vals = rec.samples.map((s) => s[m]).filter((v) => typeof v === 'number' && v >= 0);
      e.all.push(...vals);
      e.runMedians.push(median(vals));
      table.set(k, e);
    }
  }
}
console.log('');
console.log('source | engine | metric | runs | n | min | median | p95 | max | per-run medians');
console.log('---|---|---|---|---|---|---|---|---|---');
for (const [k, e] of [...table.entries()].sort()) {
  const [label, engine, , metric] = k.split('|');
  const s = sorted(e.all);
  console.log(
    [label, engine, metric, e.runMedians.length, s.length, s[0], median(s), p95(s), s[s.length - 1], e.runMedians.join(' / ')].join(' | '),
  );
}
