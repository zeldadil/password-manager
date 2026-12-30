// Aggregate QA-PERF lines (from a Playwright report.json or a CI job log) into
// per-engine dispersion: n, min, median, p95, max for each metric.
// Usage: node stats.mjs <file>...   (report.json files are walked; anything else is grepped)
import { readFileSync } from 'node:fs';

const lines = [];
for (const f of process.argv.slice(2)) {
  const text = readFileSync(f, 'utf8');
  for (const m of text.matchAll(/QA-PERF (\{.*\})/g)) {
    let s = m[1];
    // report.json stores stdout as JSON strings: unescape once.
    if (s.includes('\\"')) s = JSON.parse(`"${s}"`);
    lines.push(JSON.parse(s.replace(/\s+$/, '')));
  }
}
const acc = {};
for (const l of lines) {
  for (const s of l.samples) {
    for (const [k, v] of Object.entries(s)) {
      if (typeof v !== 'number' || k === 'requests') continue;
      ((acc[`${l.project} ${l.test} ${k}`] ??= [])).push(v);
    }
    if ('requests' in s) ((acc[`${l.project} ${l.test} requests!=1`] ??= [])).push(s.requests === 1 ? 0 : 1);
  }
}
const q = (s, p) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
console.log(`runs(lines)=${lines.length}`);
console.log('key | n | min | median | p95 | max');
for (const k of Object.keys(acc).sort()) {
  const s = [...acc[k]].sort((a, b) => a - b);
  console.log(`${k} | ${s.length} | ${s[0]} | ${q(s, 0.5)} | ${q(s, 0.95)} | ${s[s.length - 1]}`);
}
