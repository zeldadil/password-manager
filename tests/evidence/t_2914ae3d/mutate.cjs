// Negative controls for t_2914ae3d (run: node tests/evidence/t_2914ae3d/mutate.cjs [ID ...]).
// Each mutant puts back a reference from what the import screen keeps to the decoded file
// text (or keeps more rows than §5.4 allows); tests/e2e/web/import-memory.spec.ts must
// turn red ON ITS HEAP ASSERTION (the failure message is recorded, not just the exit code).
// A probe whose `from` text does not occur exactly once is reported INVALID, never SURVIVED.
// Each run rebuilds apps/web (playwright webServer: vite build), so a mutant is what runs.
// Private ports: E2E_API_PORT / E2E_CLOCK_PORT / E2E_WEB_PORT (defaults 3372/3373/4372).
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const root = path.resolve(__dirname, "../../..");

const CSV = "apps/web/src/import/browserCsv.ts";
const PLAN = "apps/web/src/import/importPlan.ts";
const PAGE = "apps/web/src/pages/ImportPage.tsx";
const SPEC = "tests/e2e/web/import-memory.spec.ts";

// [name, file, from, to]
const mutants = [
  ["M0 (the revert) parser keeps slices of the file text: detachString is the identity", CSV,
    "return s === '' ? '' : (JSON.parse(JSON.stringify(s)) as string)", "return s"],
  ["M1 name not copied (QA's retainer chain: preview.rows[i].name → file)", CSV,
    "const name = detachString(cut(full, IMPORT_LIMITS.name))", "const name = cut(full, IMPORT_LIMITS.name)"],
  ["M2 username not copied", CSV, "    username: detachString(username),\n", "    username,\n"],
  ["M3 uri not copied", CSV, "    uri: detachString(uri),\n", "    uri,\n"],
  ["M4 password not copied (a failed entry kept for Retry pins the file)", CSV,
    "    password: detachString(password),\n", "    password,\n"],
  ["M5 note not copied (a failed entry kept for Retry pins the file)", CSV,
    "    notes: detachString(notes),\n", "    notes,\n"],
  ["M6 every entry kept for Retry, not only the failed ones", PAGE,
    "      retryRef.current = failedEntries\n", "      retryRef.current = entries\n"],
  ["M7 the plan is not dropped when the report is shown", PAGE,
    "      retryRef.current = failedEntries\n      planRef.current = null\n", "      retryRef.current = failedEntries\n"],
  ["M8 a preview row keeps a reference to its plan row", PLAN,
    "    uri: row.uri,\n    status,\n", "    uri: row.uri,\n    status,\n    row,\n"],
];

function runSpec() {
  const env = {
    ...process.env,
    E2E_API_PORT: process.env.E2E_API_PORT ?? "3372",
    E2E_CLOCK_PORT: process.env.E2E_CLOCK_PORT ?? "3373",
    E2E_WEB_PORT: process.env.E2E_WEB_PORT ?? "4372",
  };
  const jsonFile = path.join(require("os").tmpdir(), `t_2914ae3d-mutate-${process.pid}.json`);
  fs.rmSync(jsonFile, { force: true });
  env.PLAYWRIGHT_JSON_OUTPUT_NAME = jsonFile;
  const r = spawnSync("npx", ["playwright", "test", SPEC, "--project=web-chromium", "--reporter=json"], {
    cwd: root, env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024,
  });
  let report;
  try {
    report = JSON.parse(fs.readFileSync(jsonFile, "utf8"));
  } catch {
    return { status: r.status, tests: [], raw: (r.stderr || "").slice(-2000) };
  }
  const tests = [];
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests) {
        const res = t.results[t.results.length - 1] ?? {};
        const msg = (res.error?.message ?? "").replace(/\u001b\[[0-9;]*m/g, "").split("\n")[0];
        tests.push({ title: spec.title, status: res.status, msg });
      }
    }
    for (const s of suite.suites ?? []) walk(s);
  };
  for (const s of report.suites) walk(s);
  return { status: r.status, tests };
}

const only = process.argv.slice(2);
const out = [];
const stamp = () => new Date().toISOString();
if (!only.length || only.includes("BASE")) {
  const base = runSpec();
  out.push(`BASE (no mutant): ${base.tests.map((t) => t.status).join(", ")} — exit ${base.status}`);
  for (const t of base.tests) out.push(`    ${t.status === "passed" ? "✓" : "×"} ${t.title}${t.msg ? ` — ${t.msg}` : ""}`);
}
for (const [name, file, from, to] of mutants) {
  if (only.length && !only.some((id) => name.startsWith(`${id} `))) continue;
  const p = path.join(root, file);
  const orig = fs.readFileSync(p, "utf8");
  const count = orig.split(from).length - 1;
  if (count !== 1) {
    out.push(`${name}: INVALID PROBE (from occurs ${count}x in ${file})`);
    continue;
  }
  try {
    fs.writeFileSync(p, orig.replace(from, () => to));
    const r = runSpec();
    const failed = r.tests.filter((t) => t.status !== "passed");
    const heapFail = failed.filter((t) => /reachable|in memory/.test(t.msg));
    const verdict = !r.tests.length
      ? `ERROR (no report: build/syntax?) ${r.raw ?? ""}`
      : heapFail.length
        ? "KILLED"
        : failed.length
          ? "FAILED ON ANOTHER ASSERTION (not a kill)"
          : "SURVIVED";
    out.push(`${name}: ${verdict} — ${r.tests.length - failed.length} passed, ${failed.length} failed`);
    for (const t of r.tests) out.push(`    ${t.status === "passed" ? "✓" : "×"} ${t.title}${t.msg ? ` — ${t.msg}` : ""}`);
  } finally {
    fs.writeFileSync(p, orig);
  }
  console.error(`${stamp()} done ${name.split(" ")[0]}`);
}
if (!only.length) fs.writeFileSync(path.join(__dirname, "mutation-results.txt"), out.join("\n") + "\n");
console.log(out.join("\n"));
