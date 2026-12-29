// Render every changed Markdown file at the base commit and in the working tree with markdown-it
// (CommonMark + GFM tables), normalise whitespace, and report every rendering difference.
// Usage: node render-diff.mjs <repo> <baseRef>
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import MarkdownIt from "markdown-it";

const [repo, base] = process.argv.slice(2);
const md = new MarkdownIt({ html: true, linkify: true });
const files = execFileSync("git", ["diff", "--name-only", base, "--", "*.md"], { cwd: repo, encoding: "utf8" })
  .split("\n").filter(Boolean);

const norm = (html) => html
  .replace(/<!-- markdownlint-[^>]*-->\n?/g, "")
  .replace(/ class="language-text"/g, "")
  .replace(/\s+/g, " ")
  .replace(/> </g, "><")
  .trim();

let same = 0;
const diffs = [];
for (const f of files) {
  let before = "";
  try { before = execFileSync("git", ["show", `${base}:${f}`], { cwd: repo, encoding: "utf8", maxBuffer: 1 << 26 }); } catch { before = ""; }
  const after = readFileSync(join(repo, f), "utf8");
  const a = norm(md.render(before));
  const b = norm(md.render(after));
  if (a === b) { same++; continue; }
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  let ja = a.length - 1, jb = b.length - 1;
  while (ja > i && jb > i && a[ja] === b[jb]) { ja--; jb--; }
  diffs.push(`${f}\n  before: …${a.slice(Math.max(0, i - 40), ja + 40)}…\n  after:  …${b.slice(Math.max(0, i - 40), jb + 40)}…`);
}
console.log(`files changed: ${files.length}; identical rendering: ${same}; different: ${diffs.length}`);
for (const d of diffs) console.log(d);
