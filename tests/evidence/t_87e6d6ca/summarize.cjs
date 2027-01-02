// Summarise QA-PERF lines of the A/B logs: node summarize.cjs <dir>
const fs = require("fs");
const path = require("path");
const dir = process.argv[2];
const med = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const rows = [];
for (const f of fs.readdirSync(dir).filter((f) => /^[AB]\d\.log$/.test(f)).sort()) {
  const txt = fs.readFileSync(path.join(dir, f), "utf8");
  for (const line of txt.split("\n")) {
    const i = line.indexOf("QA-PERF ");
    if (i < 0) continue;
    const d = JSON.parse(line.slice(i + 8));
    const s = d.samples;
    const r = { run: f.replace(".log", ""), test: d.test, project: d.project.replace("web-", "") };
    if (d.test === "large-vault-load") Object.assign(r, { median: med(s.map((x) => x.vaultLoadMs)), listFetch: med(s.map((x) => x.listFetchMs)) });
    if (d.test === "large-search") Object.assign(r, { median: med(s.map((x) => x.searchMs)), max: Math.max(...s.map((x) => x.searchMs)), debounceWindow: med(s.map((x) => x.debounceWindowMs)) });
    if (d.test === "large-tag-filter") Object.assign(r, { median: med(s.map((x) => x.tagFilterMs)), clickToFetch: med(s.map((x) => x.clickToFetchMs)), fetchToShown: med(s.map((x) => x.fetchToShownMs)) });
    rows.push(r);
  }
}
for (const test of ["large-vault-load", "large-search", "large-tag-filter"]) {
  console.log(`\n## ${test} (medians of 7 samples, ms)`);
  for (const r of rows.filter((r) => r.test === test)) {
    const { run, project, test: _t, ...rest } = r;
    console.log(`${run} ${project.padEnd(8)} ${Object.entries(rest).map(([k, v]) => `${k}=${v}`).join("  ")}`);
  }
}
for (const f of fs.readdirSync(dir).filter((f) => /-scaling/.test(f)).sort()) {
  console.log(`\n## ${f}`);
  console.log(fs.readFileSync(path.join(dir, f), "utf8").split("\n").filter((l) => l.startsWith("N=1000")).join("\n"));
}
