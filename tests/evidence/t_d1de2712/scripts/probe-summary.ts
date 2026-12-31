// Summarise probe step timings. Usage: npx tsx probe-summary.ts file.json [label]
import { readFileSync } from 'node:fs';
const rows: Record<string, number>[] = JSON.parse(readFileSync(process.argv[2]!, 'utf8'));
const label = process.argv[3] ?? '';
const keys = Object.keys(rows[0]!);
const med = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};
console.log(`${label} n=${rows.length}`);
const tot = med(rows.map((r) => r.total!));
for (const k of keys) {
  const xs = rows.map((r) => r[k]!);
  console.log(`  ${k.padEnd(14)} median ${med(xs).toFixed(1).padStart(8)} ms  max ${Math.max(...xs).toFixed(1).padStart(8)} ms  share ${((100 * med(xs)) / tot).toFixed(0)}%`);
}
