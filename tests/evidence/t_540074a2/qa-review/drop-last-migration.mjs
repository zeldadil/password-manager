import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
const dir = process.argv[2];
const jp = `${dir}/meta/_journal.json`;
const j = JSON.parse(readFileSync(jp, 'utf8'));
const last = j.entries.pop();
writeFileSync(jp, JSON.stringify(j, null, 2) + '\n');
unlinkSync(`${dir}/${last.tag}.sql`);
console.log(`dropped ${last.tag}; journal now ${j.entries.length} entries`);
