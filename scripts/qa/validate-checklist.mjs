#!/usr/bin/env node
/**
 * validate-checklist.mjs — self-validation for tests/security/NEGATIVE_TEST_CHECKLIST.md
 * (QA-001f t_11c01f92; checks 6–7 added by revision 2, t_615c6c79)
 *
 * Asserts (exit 0 = pass, exit 1 = fail):
 *   1. The five acceptance-criteria themes are present as their own §4.x sections.
 *   2. Every TEST_STRATEGY §6.2 category (A–F) is covered by at least one case ID.
 *   3. Every case ID (THEME-nn) appears on a row that also carries an owning test path
 *      (rows whose Status is `N/A` are exempt: the case no longer has a test).
 *   4. No forbidden real-looking secret / real domain appears in the document (AR-4 self-check).
 *   5. SEC-001 vectors V1–V7 and rules AR-1…AR-6 are referenced.
 *   6. Every case ID has exactly one table row, with six cells, and a Status from §2.2:
 *      `covered` | `partial` | `gap` | `planned` | `N/A`. `partial`, `gap` and `planned` must cite the
 *      tracking card (t_xxxxxxxx); `N/A` must cite the ADR / SEC-001 / roadmap phase or card that removed it.
 *   7. Every repository path cited in the "Owning test path" cell of a `covered` or `partial` row exists
 *      (file or directory, relative to the repository root) and is not a glob.
 *
 * Usage: node scripts/qa/validate-checklist.mjs [path] [--root <repo root>]
 */
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { execFileSync } from "node:child_process";

const args = process.argv.slice(2);
let rootArg = null;
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--root") rootArg = args[++i];
  else positional.push(args[i]);
}
const path = positional[0] || "tests/security/NEGATIVE_TEST_CHECKLIST.md";
let text;
try {
  text = readFileSync(path, "utf8");
} catch (e) {
  console.error(`FAIL: cannot read ${path}: ${e.message}`);
  process.exit(1);
}

// Repository root for check 7: --root, else the git toplevel of the checklist's directory, else cwd.
let cachedRoot = null;
function repoRoot() {
  if (cachedRoot) return cachedRoot;
  if (rootArg) return (cachedRoot = resolve(rootArg));
  try {
    cachedRoot = execFileSync("git", ["-C", dirname(resolve(path)), "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    cachedRoot = process.cwd();
  }
  return cachedRoot;
}

const failures = [];
const ok = (name) => console.log(`  ok - ${name}`);
const fail = (name, detail = "") => failures.push(`${name}${detail ? " — " + detail : ""}`);

const ID_RE = /\b(CRY|AUTH|LEAK|PERM|ORG|WEB|EXT|MIG)-\d{2}\b/g;
const ROW_RE = /^\| ((?:CRY|AUTH|LEAK|PERM|ORG|WEB|EXT|MIG)-\d{2}) \|/;

// Case rows: "| ID | case | expected | path | vector | status |"
const rows = [];
for (const line of text.split("\n")) {
  const m = line.match(ROW_RE);
  if (!m) continue;
  const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  rows.push({ id: m[1], cells, line });
}
const statusOf = (row) => (row.cells.length === 6 ? row.cells[5] : "");
const STATUS_RE = /^(covered|partial|gap|planned|N\/A)\b/;
const kindOf = (row) => (statusOf(row).match(STATUS_RE) || [])[1] || null;

// 1. Five mandated themes as §4.x sections
const themes = {
  "Tampered ciphertext": /### 4\.1\s+.*Tampered Ciphertext/i,
  "Auth abuse": /### 4\.2\s+.*Auth Abuse/i,
  "Leakage vectors": /### 4\.3\s+.*Leakage Vectors/i,
  "Permission bypass": /### 4\.4\s+.*Permission Bypass/i,
  "Origin spoofing": /### 4\.5\s+.*Origin Spoofing/i,
};
console.log("1. Acceptance-criteria theme coverage:");
for (const [name, re] of Object.entries(themes)) {
  re.test(text) ? ok(name) : fail(name, "missing §4 section");
}

// 2. §6.2 A–F category coverage via case-ID prefixes
const categoryMap = {
  "A. Crypto (AR-3)": /\bCRY-\d{2}\b/,
  "B. API (auth/authz/leakage)": /\b(AUTH|PERM|LEAK)-\d{2}\b/,
  "C. Bridge": /\bORG-\d{2}\b/,
  "D. Extension runtime": /\b(EXT)-\d{2}\b/,
  "E. Web UI": /\bWEB-\d{2}\b/,
  "F. Migration/backup": /\bMIG-\d{2}\b/,
};
console.log("2. TEST_STRATEGY §6.2 A–F category coverage:");
for (const [name, re] of Object.entries(categoryMap)) {
  re.test(text) ? ok(name) : fail(name, "no case ID found");
}

// 3. Every case ID lives on a row that also carries an owning test path (N/A rows exempt)
const caseIds = [...text.matchAll(ID_RE)].map((m) => m[0]);
const uniqueIds = [...new Set(caseIds)];
const pathMarker = /(\.test\.ts|\.spec\.ts|\.test\.tsx|pnpm (lint|scan:secrets|test:security)|tests\/|packages\/|apps\/)/;
console.log(`3. Owning test path per case (${uniqueIds.length} unique case IDs):`);
const missingPath = [];
let exempt = 0;
for (const id of uniqueIds) {
  const idRows = rows.filter((r) => r.id === id);
  if (idRows.length > 0 && idRows.every((r) => kindOf(r) === "N/A")) {
    exempt++;
    continue;
  }
  const hasPath = idRows.some((r) => pathMarker.test(r.line));
  if (!hasPath) missingPath.push(id);
}
missingPath.length === 0
  ? ok(`all ${uniqueIds.length - exempt} non-N/A cases reference an owning test path (${exempt} N/A exempt)`)
  : fail("cases missing a test path", missingPath.join(", "));

// 4. AR-4 hygiene — no real-looking secrets or real domains
console.log("4. Synthetic-data / no-real-secret hygiene (AR-4 self-check):");
const forbidden = [
  [/github\.com/i, "real domain github.com"],
  [/amazonaws\.com/i, "real domain amazonaws.com"],
  [/password123/i, "dictionary password"],
  [/correct-horse-battery-staple/i, "memorized passphrase"],
  [/\bAKIA[0-9A-Z]{16}\b/, "AWS access-key shape"],
  [/\b[A-Za-z0-9+/]{40,}={0,2}\b/, "long base64 blob (possible key material)"],
];
// A backticked token that is an existing repository path cannot be key material, but a long path
// (`apps/web/src/components/ResourceDetailModal…`) has the base64 alphabet: mask such tokens first.
const PATH_LIKE_RE = /^\.?[\w@.-]+(\/[\w@.*-]+)+\/?$/;
const hygieneText = text.replace(/`([^`\n]+)`/g, (whole, tok) =>
  PATH_LIKE_RE.test(tok) && existsSync(resolve(repoRoot(), tok)) ? "`<repo-path>`" : whole,
);
let clean = true;
for (const [re, label] of forbidden) {
  if (re.test(hygieneText)) {
    fail(`forbidden pattern present`, label);
    clean = false;
  }
}
clean && ok("no forbidden secret/domain patterns detected");

// 5. SEC-001 vector + rule references
console.log("5. SEC-001 traceability:");
const missingVec = ["V1", "V2", "V3", "V4", "V5", "V6", "V7"].filter((v) => !new RegExp(`\\b${v}\\b`).test(text));
const missingAr = ["AR-1", "AR-2", "AR-3", "AR-4", "AR-5", "AR-6"].filter((r) => !text.includes(r));
missingVec.length === 0 ? ok("V1–V7 all referenced") : fail("missing vector refs", missingVec.join(", "));
missingAr.length === 0 ? ok("AR-1…AR-6 all referenced") : fail("missing rule refs", missingAr.join(", "));

// 6. One row per case ID, six cells, a valid Status with its required reference
console.log("6. Status per case (§2.2):");
const CARD_RE = /\bt_[0-9a-f]{8}\b/;
const NA_REF_RE = /(ADR-\d{3}|SEC-001|PROJECT_BRIEF|phase \d|\bt_[0-9a-f]{8}\b)/;
const statusProblems = [];
const tally = { covered: [], partial: [], gap: [], planned: [], "N/A": [] };
for (const id of uniqueIds) {
  const idRows = rows.filter((r) => r.id === id);
  if (idRows.length !== 1) {
    statusProblems.push(`${id}: ${idRows.length} table rows (expected 1)`);
    continue;
  }
  const row = idRows[0];
  if (row.cells.length !== 6) {
    statusProblems.push(`${id}: ${row.cells.length} cells (expected 6 — ID, case, expected failure, path, vector, status)`);
    continue;
  }
  const kind = kindOf(row);
  const status = statusOf(row);
  if (!kind) {
    statusProblems.push(`${id}: status "${status}" is not one of covered/partial/gap/planned/N/A`);
    continue;
  }
  if (["partial", "gap", "planned"].includes(kind) && !CARD_RE.test(status)) {
    statusProblems.push(`${id}: "${kind}" without a tracking card (t_xxxxxxxx) in the Status cell`);
    continue;
  }
  if (kind === "N/A" && !NA_REF_RE.test(status)) {
    statusProblems.push(`${id}: "N/A" without the ADR / SEC-001 / roadmap phase / card that removed it`);
    continue;
  }
  tally[kind].push(id);
}
statusProblems.length === 0
  ? ok(`all ${uniqueIds.length} cases have one row and a valid status`)
  : fail("status problems", statusProblems.join("; "));

// 7. Cited paths of covered/partial rows exist and are concrete
const root = repoRoot();
console.log(`7. Cited paths exist (covered/partial rows; root ${root === process.cwd() ? "." : "<repo>"}):`);
const PATH_TOKEN_RE = /^\.?[\w@.-]+(\/[\w@.*-]+)+\/?$/;
const pathProblems = [];
let checked = 0;
for (const row of rows) {
  const kind = kindOf(row);
  if (row.cells.length !== 6 || !["covered", "partial"].includes(kind)) continue;
  const tokens = [...row.cells[3].matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((t) => PATH_TOKEN_RE.test(t));
  if (kind === "covered" && tokens.length === 0) pathProblems.push(`${row.id}: covered without a concrete path`);
  for (const t of tokens) {
    checked++;
    if (t.includes("*")) pathProblems.push(`${row.id}: glob "${t}" (a covered/partial row cites real files)`);
    else if (!existsSync(resolve(root, t))) pathProblems.push(`${row.id}: "${t}" does not exist`);
  }
}
pathProblems.length === 0
  ? ok(`${checked} cited path(s) exist`)
  : fail("cited path problems", pathProblems.join("; "));

console.log("\nStatus tally:");
for (const [k, ids] of Object.entries(tally)) console.log(`  ${k.padEnd(8)} ${String(ids.length).padStart(2)}  ${ids.join(", ")}`);

console.log();
if (failures.length > 0) {
  console.error(`FAIL (${failures.length} check group(s) failed):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log(
  `PASS — ${path} validates (5 themes, §6.2 A–F covered, ${uniqueIds.length} cases, one status each, ` +
    `${checked} cited paths exist, hygiene clean, SEC-001 referenced).`,
);
process.exit(0);
