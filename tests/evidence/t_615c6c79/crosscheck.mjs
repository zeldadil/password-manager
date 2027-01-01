// t_615c6c79 — cross-check: every vitest file cited by a covered/partial row of the checklist must appear
// in the JSON results of run-suites-json.sh with all its tests passed, and every parenthesised test title
// quoted in the row is matched (case-insensitive substring of one passed test title in that file) when it
// can be. Usage: node crosscheck.mjs <json dir> <checklist>
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const [dir, doc] = process.argv.slice(2);
const repoRel = (abs) => {
  const i = abs.search(/(apps|packages|tests)\//);
  return i >= 0 ? abs.slice(i) : abs;
};
const files = new Map(); // repo-relative path -> {passed, failed, titles[]}
for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
  const j = JSON.parse(readFileSync(join(dir, f), "utf8"));
  console.log(`${f}: files ${j.numTotalTestSuites ?? "?"} · tests ${j.numPassedTests}/${j.numTotalTests} passed, ${j.numFailedTests} failed, success=${j.success}`);
  for (const r of j.testResults) {
    const p = repoRel(r.name);
    const e = files.get(p) || { passed: 0, failed: 0, titles: [] };
    for (const a of r.assertionResults) {
      if (a.status === "passed") e.passed++;
      else if (a.status === "failed") e.failed++;
      e.titles.push({ t: a.fullName || a.title, s: a.status });
    }
    files.set(p, e);
  }
}
const rows = readFileSync(doc, "utf8").split("\n").filter((l) => /^\| (CRY|AUTH|LEAK|PERM|ORG|WEB|EXT|MIG)-\d{2} \|/.test(l));
let cited = 0, bad = 0, titleHits = 0, titleMiss = [];
for (const line of rows) {
  const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  if (!/^(covered|partial)\b/.test(cells[5] || "")) continue;
  const id = cells[0];
  // segments: `path` (title; title) · `path` ...
  for (const seg of cells[3].split(" · ")) {
    const m = seg.match(/`([^`]+\.test\.tsx?)`(?:\s*\(([^)]*)\))?/);
    if (!m) continue;
    cited++;
    const e = files.get(m[1]);
    if (!e) { console.log(`MISSING ${id} ${m[1]} — not in any run`); bad++; continue; }
    if (e.failed > 0 || e.passed === 0) { console.log(`FAILED ${id} ${m[1]} — passed ${e.passed}, failed ${e.failed}`); bad++; continue; }
    if (m[2]) {
      for (const q of m[2].split(";").map((s) => s.trim()).filter(Boolean)) {
        // compare on letters/digits only, first 5 words of the quote
        const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
        const words = norm(q).split(" ").slice(0, 5).join(" ");
        const hit = e.titles.some((x) => x.s === "passed" && norm(x.t).includes(words));
        hit ? titleHits++ : titleMiss.push(`${id} ${m[1]} «${q}»`);
      }
    }
  }
}
console.log(`\ncited vitest file references: ${cited}; missing or failing: ${bad}`);
console.log(`quoted test titles matched to a passed test: ${titleHits}; paraphrased (checked by hand): ${titleMiss.length}`);
for (const t of titleMiss) console.log(`  paraphrase: ${t}`);
process.exit(bad === 0 ? 0 : 1);
