// QA t_9bf1a659: source mutants for PR #297 (applied one at a time on the merged tree, restored by git checkout).
// usage: node mutate.mjs <repoDir> <mutantId>   -> exit 0 applied, 3 anchor not found exactly once
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const M = {
  M1_notes_in_description: ['apps/web/src/pages/ImportPage.tsx', "    description: '',\n", '    description: entry.row.notes,\n'],
  M2_extra_wins_over_v_password: ['apps/web/src/api/resources.ts', '{ ...secretExtra, v: 1, password }', '{ v: 1, password, ...secretExtra }'],
  M3_concurrency_8: ['apps/web/src/import/importRunner.ts', 'export const IMPORT_CONCURRENCY = 4', 'export const IMPORT_CONCURRENCY = 8'],
  M4_retry_new_ids: ['apps/web/src/pages/ImportPage.tsx', '    const entries = retryRef.current\n', '    const entries = retryRef.current.map((e) => ({ ...e, idRef: { current: crypto.randomUUID() } }))\n'],
  M5_never_stop: ['apps/web/src/pages/ImportPage.tsx', 'shouldContinue: () => mountedRef.current && !stopRef.current && keyRef.current === key,', 'shouldContinue: () => true,'],
  M6_console_leak: ['apps/web/src/pages/ImportPage.tsx', "        if (outcome.state === 'created') {\n", "        if (outcome.state === 'created') {\n          console.debug('imported', entry.row.name, entry.row.password)\n"],
  M7_session_storage_leak: ['apps/web/src/pages/ImportPage.tsx', '      setRunError(null)\n      stopRef.current = false\n', "      setRunError(null)\n      sessionStorage.setItem('qa-import', JSON.stringify(entries.map((e) => e.row)))\n      stopRef.current = false\n"],
  M8_preview_shows_password: ['apps/web/src/import/importPlan.ts', '    username: row.username,\n', "    username: `${row.username} ${row.password}`,\n"],
  M9_no_409_recovery: ['apps/web/src/api/resources.ts', '      if (!isIdConflict(error)) throw error\n', '      throw error\n'],
  M10_utf8_not_fatal: ['apps/web/src/import/browserCsv.ts', 'fatal: true', 'fatal: false'],
  M11_notes_as_metadata_field: ['apps/web/src/api/resources.ts', "client.post<ResourceDto>('/resources', { id, ...metadata, ...secret })", "client.post<ResourceDto>('/resources', { id, ...metadata, ...secret, ...(secretExtra ?? {}) })"],
  // Spike (not a mutant): drop the preview state when the report is shown — does the CSV text leave the heap?
  S1_drop_preview_on_report: ['apps/web/src/pages/ImportPage.tsx', "        notesStored: context.priorNotes + notesStored,\n      })\n      setStep('report')\n", "        notesStored: context.priorNotes + notesStored,\n      })\n      setPreview(null)\n      setStep('report')\n"],
  // Spike: preview lines hold flat copies of the metadata, not slices of the decoded file.
  S2_flat_preview_strings: ['apps/web/src/import/importPlan.ts', '    name: row.name,\n    username: row.username,\n    uri: row.uri,\n', '    name: JSON.parse(JSON.stringify(row.name)) as string,\n    username: JSON.parse(JSON.stringify(row.username)) as string,\n    uri: JSON.parse(JSON.stringify(row.uri)) as string,\n'],
};

const [repo, id] = process.argv.slice(2);
if (!M[id]) {
  console.log(`unknown mutant ${id}; known: ${Object.keys(M).join(' ')}`);
  process.exit(2);
}
const [file, from, to] = M[id];
const p = join(repo, file);
const src = readFileSync(p, 'utf8');
const n = src.split(from).length - 1;
if (n !== 1) {
  console.log(`INVALID anchor ${id}: ${n} matches in ${file}`);
  process.exit(3);
}
writeFileSync(p, src.replace(from, to));
console.log(`applied ${id} to ${file}`);
