// Mutation probe for t_87e6d6ca (run from the repo root: node tests/evidence/t_87e6d6ca/mutate.cjs).
// Each mutant breaks one claim of the vault-table render optimization (or of the markup
// moved into VaultTable.tsx); the listed test files must turn red. A probe whose `from`
// text does not occur exactly once is reported INVALID, never SURVIVED.
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const web = path.resolve(__dirname, "../../../apps/web");

const TABLE = "src/pages/VaultTable.tsx";
const PAGE = "src/pages/VaultPage.tsx";

const T_COST = ["src/pages/VaultPage.renderCost.test.tsx"];
const T_VAULT = [
  "src/pages/VaultPage.test.tsx",
  "src/pages/VaultPage.optimistic.test.tsx",
  "src/pages/VaultPage.detail.test.tsx",
  "src/pages/VaultPage.tagFilter.test.tsx",
];

// [name, file, from, to, tests]  (from = array of [from, to] pairs for multi-edit mutants)
const mutants = [
  // ── render cost (VaultPage.renderCost.test.tsx) ──
  ["C1 rows not memoized", TABLE, "const VaultRow = memo(function VaultRow({", "const VaultRow = (function VaultRow({", T_COST],
  ["C2 table not memoized (rows still are)", TABLE, "const VaultTable = memo(function VaultTable({", "const VaultTable = (function VaultTable({", T_COST],
  ["C3 neither table nor rows memoized", TABLE, [
    ["const VaultRow = memo(function VaultRow({", "const VaultRow = (function VaultRow({"],
    ["const VaultTable = memo(function VaultTable({", "const VaultTable = (function VaultTable({"],
  ], null, T_COST],
  ["C4 onView re-created on each page render", PAGE, "onView={setDetailId}", "onView={(id) => setDetailId(id)}", T_COST],
  ["C5 rows re-created on each page render", PAGE, "rows={overlaid}", "rows={overlaid.map((r) => ({ ...r }))}", T_COST],
  ["C6 folder lookup passed to every row", TABLE, "folderName={row.folderId ? folderName : undefined}", "folderName={folderName}", T_COST],
  ["C7 tag lookup passed to every row", TABLE, "tagName={tagged ? tagName : undefined}", "tagName={tagName}", T_COST],
  ["C8 tag-loading flag passed to every row", TABLE, "tagsPending={tagged && tagsPending}", "tagsPending={tagsPending}", T_COST],
  // ── one table body per list (VaultPage.renderCost.test.tsx) ──
  ["S1 table body kept across lists (no key)", TABLE, "<tbody key={listKey} onClick={handleClick}>", "<tbody onClick={handleClick}>", T_COST],
  ["S2 list key follows the request, not the shown rows", PAGE, "const listKey = isPlaceholderData ? shownListKey : requestedListKey", "const listKey = requestedListKey", T_COST],
  // ── plain row anchors handled like router links (VaultPage.renderCost.test.tsx) ──
  ["L1 Meta click taken over by the app", TABLE, "!event.metaKey &&", "", T_COST],
  ["L2 middle button taken over by the app", TABLE, "event.button === 0 &&", "", T_COST],
  ["L3 plain click left to the browser (full page load)", TABLE, "      event.preventDefault()\n      navigate(", "      navigate(", T_COST],
  ["L4 plain click does not navigate in the app", TABLE, "navigate(link.getAttribute('href') ?? '/')", "void link", T_COST],
  // ── markup moved from VaultPage into VaultTable (existing VaultPage tests) ──
  ["V1 tag names never shown as loading", TABLE, "{tagIds.length > 0 && tagsPending ? (", "{false ? (", T_VAULT],
  ["V2 pending edit not marked busy", TABLE, "aria-busy={pendingSave ? true : undefined}", "aria-busy={undefined}", [...T_VAULT, ...T_COST]],
  ["V3 View opens nothing", TABLE, "onClick={() => onView(row.id)}", "onClick={() => {}}", T_VAULT],
  ["V4 folder name ignored", TABLE, "const folder = row.folderId && folderName ? folderName(row.folderId, UNKNOWN_FOLDER) : null", "const folder = null", T_VAULT],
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
    const reasons = [...txt.matchAll(/×[^\n]*\n\s+(→ [^\n]*)/g)].map((m) => m[1].trim());
    const summary = (txt.match(/Tests\s+.*$/m) || ["?"])[0];
    const verdict = r.status !== 0 && failed.length ? "KILLED" : r.status !== 0 ? "ERROR (no failing test: syntax?)" : "SURVIVED";
    out.push(`${name}: ${verdict} — ${summary}`);
    failed.forEach((f, i) => {
      out.push(`    × ${f}`);
      if (reasons[i]) out.push(`      ${reasons[i].slice(0, 200)}`);
    });
  } finally {
    fs.writeFileSync(p, orig);
  }
}
if (!only.length) fs.writeFileSync(path.join(__dirname, "mutation-results.txt"), out.join("\n") + "\n");
console.log(out.join("\n"));
