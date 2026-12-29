"""Targeted, form-only fixes for non-MD013 markdownlint findings (t_d4cbe6c1)."""
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(sys.argv[1])


def sub_once(path, old, new):
    p = ROOT / path
    s = p.read_text(encoding="utf-8")
    if s.count(old) != 1:
        raise SystemExit(f"{path}: expected exactly one match for {old!r}, got {s.count(old)}")
    p.write_text(s.replace(old, new), encoding="utf-8")


# MD056: unescaped pipes inside code spans split the table cell (data was dropped on render).
for f in ["architecture/adr/ADR-002-overall-architecture.md", "architecture/adr/ADR-005-extension-bridge-protocol.md"]:
    sub_once(f, '`{ state: "locked" | "unlocked", ts: number }`', '`{ state: "locked" \\| "unlocked", ts: number }`')
sub_once("docs/decisions/qa-signoff-gate-s10-open-items-t_7dd3b960.md",
         "`grandfather|pre-epoch|sign-off gate`", "`grandfather\\|pre-epoch\\|sign-off gate`")

# MD033: `<raison>` is a placeholder in prose, rendered as an (invisible) HTML tag. Escape it.
sub_once("CLAUDE.md", '"BLOCKED: <raison>"', '"BLOCKED: \\<raison>"')

# MD046: the single indented code block becomes fenced (same <pre><code> rendering).
sub_once("docs/security/gitleaks-baseline.md",
         "\n\n    <commit sha>:<file>:<rule id>:<line>\n\n",
         "\n\n```text\n<commit sha>:<file>:<rule id>:<line>\n```\n\n")

# MD001: h1 followed by h3 — promote the skipped level.
p = ROOT / "docs/decisions/qa-signoff-gate-followups-t_527d4720.md"
s = p.read_text(encoding="utf-8")
s = re.sub(r"^### ", "## ", s, flags=re.M)
p.write_text(s, encoding="utf-8")
sub_once("docs/decisions/qa-signoff-gate-s10-open-items-t_7dd3b960.md",
         "\n### What this card does *not* claim\n", "\n## What this card does *not* claim\n")

# MD040: bare opening fences get the neutral `text` info string.
out = subprocess.run(["npx", "-y", "markdownlint-cli2@0.14.0"], cwd=ROOT, capture_output=True, text=True)
hits = {}
for line in (out.stdout + out.stderr).splitlines():
    m = re.match(r"^(.+?):(\d+)(?::\d+)? MD040/", line)
    if m:
        hits.setdefault(m.group(1), []).append(int(m.group(2)))
for f, nums in hits.items():
    p = ROOT / f
    lines = p.read_text(encoding="utf-8").split("\n")
    for n in nums:
        cur = lines[n - 1]
        m = re.match(r"^(\s*(?:>\s*)*)(`{3,}|~{3,})\s*$", cur)
        if not m:
            raise SystemExit(f"{f}:{n}: unexpected fence line {cur!r}")
        lines[n - 1] = m.group(1) + m.group(2) + "text"
    p.write_text("\n".join(lines), encoding="utf-8")
    print(f"MD040 {f}: {len(nums)} fence(s)")
