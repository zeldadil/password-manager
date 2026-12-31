// Summarise vitest JSON reports: per-test duration stats for the change-password file.
// Usage: npx tsx summarize.ts DIR [titleSubstring]
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2]!;
const needle = process.argv[3] ?? 'wrong change attempts lock the account';
const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
const lock: number[] = [];
const all = new Map<string, number[]>();
let failed = 0;
for (const f of files) {
  const r = JSON.parse(readFileSync(join(dir, f), 'utf8'));
  for (const tr of r.testResults) {
    for (const a of tr.assertionResults) {
      const d = a.duration ?? 0;
      if (!all.has(a.title)) all.set(a.title, []);
      all.get(a.title)!.push(d);
      if (a.status !== 'passed') failed++;
      if (a.title.includes(needle)) lock.push(d);
    }
  }
}
const stat = (xs: number[]) => {
  const s = [...xs].sort((x, y) => x - y);
  const med = s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
  return { n: s.length, median: +med.toFixed(1), max: +s[s.length - 1]!.toFixed(1), min: +s[0]!.toFixed(1) };
};
console.log('reports:', files.length, 'non-passed assertions:', failed);
console.log('LOCK TEST', JSON.stringify(stat(lock)));
const rows = [...all.entries()].map(([t, xs]) => ({ t, ...stat(xs) })).sort((a, b) => b.median - a.median);
for (const r of rows.slice(0, 8)) console.log(`${r.median}\t${r.max}\t${r.t.slice(0, 90)}`);
