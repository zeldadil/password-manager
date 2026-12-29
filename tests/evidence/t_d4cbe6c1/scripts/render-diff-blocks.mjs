// Like render-diff.mjs, but prints every differing block (line-level diff of the rendered HTML,
// one block-level element per line) instead of a single first-to-last window.
// Usage: node render-diff-blocks.mjs <repo> <baseRef>
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import MarkdownIt from "markdown-it";

const [repo, base] = process.argv.slice(2);
const md = new MarkdownIt({ html: true, linkify: true });
const files = execFileSync("git", ["diff", "--name-only", base, "--", "*.md"], { cwd: repo, encoding: "utf8" })
  .split("\n").filter(Boolean);

const blocks = (html) => html
  .replace(/<!-- markdownlint-[^>]*-->\n?/g, "")
  .replace(/ class="language-text"/g, "")
  .replace(/\s+/g, " ")
  .replace(/> </g, "><")
  .replace(/<(\/?(?:p|li|ul|ol|h[1-6]|pre|table|tr|blockquote|details|summary|hr)\b[^>]*)>/g, "\n<$1>")
  .split("\n").map((s) => s.trim()).filter(Boolean);

function lcsDiff(a, b) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { i++; j++; continue; }
    if (j < m && (i === n || dp[i][j + 1] >= dp[i + 1][j])) out.push("+ " + b[j++]);
    else out.push("- " + a[i++]);
  }
  return out;
}

let identical = 0;
for (const f of files) {
  let before = "";
  try { before = execFileSync("git", ["show", `${base}:${f}`], { cwd: repo, encoding: "utf8", maxBuffer: 1 << 26 }); } catch { before = ""; }
  const after = readFileSync(join(repo, f), "utf8");
  const d = lcsDiff(blocks(md.render(before)), blocks(md.render(after)));
  if (!d.length) { identical++; continue; }
  console.log(`=== ${f} (${d.length} differing block line(s))`);
  for (const l of d) console.log("  " + (l.length > 300 ? l.slice(0, 300) + "…" : l));
}
console.log(`files changed: ${files.length}; identical rendering: ${identical}; different: ${files.length - identical}`);
