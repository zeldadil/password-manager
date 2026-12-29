"""Insert invisible markdownlint suppression comments for MD036 (t_d4cbe6c1)."""
import sys
from pathlib import Path

ROOT = Path(sys.argv[1])
# No free text after the rule name: markdownlint reads extra words as rule names or tags
# ("headings" is a tag that would disable every heading rule).
C = "<!-- markdownlint-disable-next-line MD036 -->"
FOOTER = "signature line of the ADR, not a heading"
TARGETS = {
    "architecture/adr/ADR-002-overall-architecture.md": ("*Date: 2026-09-16 ·", FOOTER),
    "architecture/adr/ADR-003-data-model.md": ("*Date: 2026-09-16 ·", FOOTER),
    "architecture/adr/ADR-005-extension-bridge-protocol.md": ("*Date: 2026-09-16 ·", FOOTER),
    "architecture/adr/ADR-006-workspace-manifest-crypto-path.md": ("*Date: 2026-09-17 ·", FOOTER),
}
for f, (start, why) in TARGETS.items():
    p = ROOT / f
    lines = p.read_text(encoding="utf-8").split("\n")
    idx = [i for i, l in enumerate(lines) if l.startswith(start)]
    assert len(idx) == 1, (f, idx)
    lines.insert(idx[0], C)
    p.write_text("\n".join(lines), encoding="utf-8")

# setup.md: the seven numbered checklist labels are bold lead-ins, kept as-is (turning them into
# headings would add anchors / TOC entries, i.e. a rendering change).
p = ROOT / "docs/development/setup.md"
lines = p.read_text(encoding="utf-8").split("\n")
first = next(i for i, l in enumerate(lines) if l == "**1. API health**")
last = next(i for i, l in enumerate(lines) if l.startswith("**7. E2E smoke test"))
lines.insert(last + 2, "<!-- markdownlint-enable MD036 -->")
lines.insert(last + 2, "")
lines.insert(first, "")
lines.insert(first, "<!-- markdownlint-disable MD036 -->")
p.write_text("\n".join(lines), encoding="utf-8")

p = ROOT / "README.md"
s = p.read_text(encoding="utf-8")
assert s.count("\n**Platform notes**\n") == 1
s = s.replace("\n**Platform notes**\n",
              "\n<!-- markdownlint-disable-next-line MD036 -->\n"
              "**Platform notes**\n")
p.write_text(s, encoding="utf-8")
