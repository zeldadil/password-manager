// Per-run CSV of the lockout test duration from a directory of vitest JSON reports.
// Usage: npx tsx runs-csv.ts DIR LABEL
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const [dir, label] = [process.argv[2]!, process.argv[3]!];
const files = readdirSync(dir).filter((f) => f.endsWith('.json'))
  .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
for (const f of files) {
  const r = JSON.parse(readFileSync(join(dir, f), 'utf8'));
  const a = r.testResults.flatMap((t: any) => t.assertionResults)
    .find((x: any) => x.title.includes('wrong change attempts lock the account'));
  console.log(`${label},${f.replace('.json', '')},${a.status},${a.duration.toFixed(1)},${r.numFailedTests}`);
}
