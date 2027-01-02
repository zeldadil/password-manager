// Summarise CI QA-PERF lines (one JSON per line): node cisum.cjs <file>...
const fs = require("fs");
const med = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
for (const f of process.argv.slice(2)) {
  console.log(`## ${f}`);
  for (const line of fs.readFileSync(f, "utf8").split("\n").filter(Boolean)) {
    const d = JSON.parse(line);
    const s = d.samples;
    const p = d.project.replace("web-", "").padEnd(8);
    if (d.test === "large-search")
      console.log(`search     ${p} median=${med(s.map((x) => x.searchMs))} samples=${s.map((x) => x.searchMs).join("/")} debounceWindow=${med(s.map((x) => x.debounceWindowMs))}`);
    if (d.test === "large-tag-filter")
      console.log(`tag-filter ${p} median=${med(s.map((x) => x.tagFilterMs))} clickToFetch=${med(s.map((x) => x.clickToFetchMs))} fetchToShown=${med(s.map((x) => x.fetchToShownMs))}`);
    if (d.test === "large-vault-load")
      console.log(`vault-load ${p} median=${med(s.map((x) => x.vaultLoadMs))} listFetch=${med(s.map((x) => x.listFetchMs))}`);
  }
}
