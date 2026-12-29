// Replace QA_OLD with QA_NEW in QA_FILE; exit 1 unless exactly one occurrence.
import { readFileSync, writeFileSync } from 'node:fs';
const { QA_OLD: oldS, QA_NEW: newS, QA_FILE: file } = process.env;
const src = readFileSync(file, 'utf8');
const n = src.split(oldS).length - 1;
if (n !== 1) {
  console.error(`replace-once: ${n} occurrences in ${file}`);
  process.exit(1);
}
writeFileSync(file, src.replace(oldS, () => newS));
