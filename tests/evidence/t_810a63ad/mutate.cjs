// Mutation probe for t_810a63ad (run: node tests/evidence/t_810a63ad/mutate.cjs).
// Each mutant breaks one claim of the import screen (ADR-014 §3–§6) or of its helpers;
// the listed unit/component test files must turn red. A probe whose `from` text does not
// occur exactly once is reported INVALID, never SURVIVED.
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const web = path.resolve(__dirname, "../../../apps/web");

const RES = "src/api/resources.ts";
const RUN = "src/import/importRunner.ts";
const PLAN = "src/import/importPlan.ts";
const PAGE = "src/pages/ImportPage.tsx";
const STORE = "src/stores/importNoticeStore.ts";
const NOTICE = "src/components/ImportStoppedNotice.tsx";

const T_RES = ["src/api/resources.test.ts"];
const T_RUN = ["src/import/importRunner.test.ts"];
const T_PLAN = ["src/import/importPlan.test.ts"];
const T_PAGE = ["src/pages/ImportPage.test.tsx"];

// [name, file, from, to, tests]
const mutants = [
  // ── §3 helper: extra keys sealed inside the secret ──
  ["H1 extra keys win over v/password", RES, "{ ...secretExtra, v: 1, password }", "{ v: 1, password, ...secretExtra }", T_RES],
  ["H2 extra keys dropped from the seal", RES, "{ ...secretExtra, v: 1, password }", "{ v: 1, password }", T_RES],
  ["H3 extra keys sent as plaintext metadata", RES, "{ id, ...metadata, ...secret }", "{ id, ...metadata, ...secret, ...secretExtra }", T_RES],
  ["H4 manual create seals an extra key", RES, "{ ...secretExtra, v: 1, password }", "{ notes: '', ...secretExtra, v: 1, password }", T_RES],
  // ── §6 runner ──
  ["R1 5 requests in flight", RUN, "export const IMPORT_CONCURRENCY = 4", "export const IMPORT_CONCURRENCY = 5", [...T_RUN, ...T_PAGE]],
  ["R2 stop ignored", RUN, "      if (!shouldContinue()) {", "      if (false) {", [...T_RUN, ...T_PAGE]],
  ["R3 a failure aborts the run", RUN, "        outcome = { state: 'failed', status: failureStatus(error) }", "        throw error", [...T_RUN, ...T_PAGE]],
  ["R4 no-answer reported as status 0", RUN, "error.httpStatus > 0", "error.httpStatus >= 0", T_RUN],
  ["R5 failure carries the error message", RUN, "outcome = { state: 'failed', status: failureStatus(error) }", "outcome = { state: 'failed', status: failureStatus(error), message: String(error) } as ItemOutcome", T_RUN],
  ["R6 one request at a time", RUN, "const lanes = Math.max(1, Math.min(concurrency, items.length))", "const lanes = 1", [...T_RUN, ...T_PAGE]],
  // ── §4 duplicates, §5.3 preview, §6 ids ──
  ["P1 vault duplicates not detected", PLAN, "const status: PlannedStatus = inVault.has(row.duplicateKey)", "const status: PlannedStatus = false", T_PLAN],
  ["P2 file duplicates not detected", PLAN, "    inFile.add(row.duplicateKey)\n", "", T_PLAN],
  ["P3 file duplicates imported by default", PLAN, "plan.entries.filter((e) => e.status === 'new')", "plan.entries.filter((e) => e.status !== 'duplicate-vault')", T_PLAN],
  ["P4 preview row carries the password", PLAN, "    uri: row.uri,\n    status,", "    uri: row.uri,\n    status,\n    password: row.password,", T_PLAN],
  ["P5 preview row carries the note", PLAN, "    uri: row.uri,\n    status,", "    uri: row.uri,\n    status,\n    note: row.notes,", T_PLAN],
  ["P6 incomplete vault read as checked", PLAN, "vaultChecked: existing !== null,", "vaultChecked: true,", T_PLAN],
  ["P7 ids not UUID v4 (row number)", PLAN, "return { idRef: { current: newId() }, status, row }", "return { idRef: { current: String(row.rowNumber) }, status, row }", T_PLAN],
  // ── the screen ──
  ["S1 note imported into the plaintext description", PAGE, "    description: '',", "    description: entry.row.notes,", T_PAGE],
  ["S2 note not sealed", PAGE, "entry.row.notes !== '' ? { secretExtra: { notes: entry.row.notes } } : {}", "{}", T_PAGE],
  // The screen stops a run through two guards on purpose: the unmount cleanup sets
  // stopRef, and shouldContinue also reads mountedRef / the vault key. Either one alone
  // stops the run (removing only one is an equivalent mutant), so S3 removes both.
  ["S3 run ignores leaving the screen / the lock (both guards removed)", PAGE, [
    ["shouldContinue: () => mountedRef.current && !stopRef.current && keyRef.current === key,", "shouldContinue: () => !stopRef.current,"],
    ["      mountedRef.current = false\n      stopRef.current = true\n", "      mountedRef.current = false\n"],
  ], null, T_PAGE],
  ["S4 Stop button does nothing", PAGE, "              onClick={() => {\n                stopRef.current = true", "              onClick={() => {\n                void stopRef", T_PAGE],
  ["S5 incomplete vault does not block the import", PAGE, "const blockedByVaultCheck = preview !== null && !preview.vaultChecked && !skipVaultCheck", "const blockedByVaultCheck = false", T_PAGE],
  ["S6 duplicates always imported", PAGE, "const entries = entriesToImport(plan, { includeDuplicates })", "const entries = entriesToImport(plan, { includeDuplicates: true })", T_PAGE],
  ["S7 file input not reset after reading", PAGE, "      // The file reference is not needed any more (§5.4).\n      input.value = ''\n", "", T_PAGE],
  ["S8 no notice when the screen went away", PAGE, "        recordNotice({", "        void ({", T_PAGE],
  ["S9 retry draws new ids", PAGE, "    const entries = retryRef.current\n", "    const entries = retryRef.current.map((e) => ({ ...e, idRef: { current: crypto.randomUUID() } }))\n", T_PAGE],
  ["S10 failed line shows the password", PAGE, "            name: entry.row.name,\n            status: outcome.status,", "            name: entry.row.password,\n            status: outcome.status,", T_PAGE],
  ["S11 report forgets the first run after a retry", PAGE, "        created: context.priorCreated + created,", "        created,", T_PAGE],
  ["S12 notice counts only the last run", PAGE, "          imported: context.priorCreated + created,", "          imported: created + 1,", T_PAGE],
  ["S13 folder ignored", PAGE, "valuesFor(entry, context.folderId)", "valuesFor(entry, null)", T_PAGE],
  ["S14 failed entries dropped from Retry", PAGE, "      retryRef.current = failedEntries\n", "      retryRef.current = []\n", T_PAGE],
  ["S15 report shows the stop as finished", PAGE, "        stopped: result.stopped,", "        stopped: false,", T_PAGE],
  // ── the notice store / component ──
  ["N1 notice shown to any account", STORE, "return notice !== null && notice.account === account ? notice : null", "return notice", T_PAGE],
  ["N2 re-run caveat always the checked one", NOTICE, "{notice.vaultChecked ? IMPORT_MESSAGES.rerun : IMPORT_MESSAGES.rerunUnchecked}", "{IMPORT_MESSAGES.rerun}", T_PAGE],
];

const only = process.argv.slice(2);
const out = [];
for (const [name, file, fromOrEdits, to, tests] of mutants) {
  if (only.length && !only.some((id) => name.startsWith(`${id} `))) continue;
  const p = `${web}/${file}`;
  const orig = fs.readFileSync(p, "utf8");
  const edits = Array.isArray(fromOrEdits) ? fromOrEdits : [[fromOrEdits, to]];
  let mutated = orig;
  const bad = edits.find(([from]) => mutated.split(from).length - 1 !== 1);
  if (bad) {
    out.push(`${name}: INVALID PROBE (from occurs ${orig.split(bad[0]).length - 1}x in ${file})`);
    continue;
  }
  for (const [from, into] of edits) mutated = mutated.replace(from, () => into);
  try {
    fs.writeFileSync(p, mutated);
    const r = spawnSync("npx", ["vitest", "run", ...tests], { cwd: web, encoding: "utf8" });
    const txt = (r.stdout || "") + (r.stderr || "");
    const failed = [...txt.matchAll(/^\s*× (.*?)(?: \d+ms)?$/gm)].map((m) => m[1].trim());
    const summary = (txt.match(/Tests\s+.*$/m) || ["?"])[0];
    const verdict = r.status !== 0 && failed.length ? "KILLED" : r.status !== 0 ? "ERROR (no failing test: syntax?)" : "SURVIVED";
    out.push(`${name}: ${verdict} — ${summary}`);
    for (const f of failed) out.push(`    × ${f}`);
  } finally {
    fs.writeFileSync(p, orig);
  }
}
if (!only.length) fs.writeFileSync(path.join(__dirname, "mutation-results.txt"), out.join("\n") + "\n");
console.log(out.join("\n"));
