// Summarise one series (before/ or after/) produced by ab-runs.sh.
// Usage: npx tsx summarize-suite.ts OUTDIR before|after
// Prints: wall-clock per run, vitest-reported suite duration per run, failed
// assertions, the lockout test (t_d1de2712) stats, and the slowest files/tests.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2]!;
const series = process.argv[3]!;
const dir = join(root, series);
const label = `${root.split('/').pop()} / ${series}`;
const LOCK = 'wrong change attempts lock the account';

const stat = (xs: number[]) => {
  if (xs.length === 0) return { n: 0 };
  const s = [...xs].sort((a, b) => a - b);
  const med = s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
  return { n: s.length, min: +s[0]!.toFixed(1), median: +med.toFixed(1), max: +s[s.length - 1]!.toFixed(1) };
};

const wall = readFileSync(join(root, 'runs.tsv'), 'utf8')
  .trim()
  .split('\n')
  .map((l: string) => l.split('\t'))
  .filter((c: string[]) => c[0] === series)
  .map(([, i, rc, s, la]: string[]) => ({ i: Number(i), rc: Number(rc), s: Number(s), la: Number(la) }));

const reports = readdirSync(dir).filter((f) => /^run-\d+\.json$/.test(f));
const suiteMs: number[] = [];
const lock: number[] = [];
const perFile = new Map<string, number[]>();
const perTest = new Map<string, number[]>();
let tests = 0;
let notPassed = 0;
const failures: string[] = [];
for (const f of reports) {
  const r = JSON.parse(readFileSync(join(dir, f), 'utf8'));
  const start = r.startTime as number;
  let end = start;
  for (const tr of r.testResults) {
    end = Math.max(end, tr.endTime ?? start);
    const file = String(tr.name).replace(/^.*apps\/services\/api\//, '');
    const fd = (tr.endTime ?? 0) - (tr.startTime ?? 0);
    if (!perFile.has(file)) perFile.set(file, []);
    perFile.get(file)!.push(fd);
    for (const a of tr.assertionResults) {
      tests++;
      const d = a.duration ?? 0;
      const key = `${file} › ${a.title}`;
      if (!perTest.has(key)) perTest.set(key, []);
      perTest.get(key)!.push(d);
      if (a.status !== 'passed') {
        notPassed++;
        failures.push(`${f}: ${key} [${a.status}] ${(a.failureMessages ?? []).join(' ').slice(0, 160)}`);
      }
      if (a.title.includes(LOCK)) lock.push(d);
    }
  }
  suiteMs.push(end - start);
}

console.log(`== ${label}`);
console.log(`runs: ${wall.length}, failed runs (rc!=0): ${wall.filter((w) => w.rc !== 0).length}`);
console.log(`assertions: ${tests}, non-passed: ${notPassed}`);
for (const x of failures.slice(0, 20)) console.log(`  FAIL ${x}`);
console.log(`loadavg(1m) at run start: ${wall.map((w) => w.la).join(', ')}`);
console.log(`wall-clock s: ${wall.map((w) => w.s.toFixed(1)).join(', ')} -> ${JSON.stringify(stat(wall.map((w) => w.s)))}`);
console.log(`vitest suite ms: ${JSON.stringify(stat(suiteMs))}`);
console.log(`LOCKOUT TEST ms: ${JSON.stringify(stat(lock))}`);
console.log('slowest files (median ms / max ms):');
for (const [k, v] of [...perFile.entries()].map(([k, v]) => [k, stat(v)] as const).sort((a, b) => (b[1].median ?? 0) - (a[1].median ?? 0)).slice(0, 10))
  console.log(`  ${v.median}\t${v.max}\t${k}`);
console.log('slowest tests by max (median ms / max ms):');
for (const [k, v] of [...perTest.entries()].map(([k, v]) => [k, stat(v)] as const).sort((a, b) => (b[1].max ?? 0) - (a[1].max ?? 0)).slice(0, 10))
  console.log(`  ${v.median}\t${v.max}\t${k.slice(0, 140)}`);
