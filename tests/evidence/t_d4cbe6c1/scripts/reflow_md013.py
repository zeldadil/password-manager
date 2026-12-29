"""Form-only MD013 reflow for lines flagged by markdownlint-cli2 (t_d4cbe6c1).

Only lines reported by MD013 are touched. Each one is split at spaces into lines of at most WIDTH
characters. Rules that keep the rendered output identical:
  * never break inside an inline code span, a link destination `](...)`, an autolink/HTML tag `<...>`;
  * never let a continuation line start with something CommonMark reads as a block start
    (list marker, ATX heading, blockquote, fence, table pipe, setext underline, HTML block, ordered marker);
  * continuation lines get the indentation of the list item content (or the blockquote prefix),
    so the text stays in the same paragraph / list item;
  * a trailing hard break (two spaces or backslash) stays on the last segment.
Lines with no admissible break point are left as they are and reported.
"""
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(sys.argv[1])
WIDTH = 120

BLOCK_START = re.compile(
    r"^(?:[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$)|#{1,6}(?:\s|$)|>|`{3,}|~{3,}|\||=+\s*$|-+\s*$|_+\s*$|\*+\s*$"
    r"|<[A-Za-z/!?]|\[[^\]]*\]:)"
)
LIST_ITEM = re.compile(r"^(\s*)([-*+]|\d{1,9}[.)])(\s+)(\[[ xX]\]\s+)?")
QUOTE = re.compile(r"^((?:\s{0,3}>\s?)+)")


def protected_spans(text):
    spans = []
    i = 0
    while i < len(text):
        if text[i] == "\\":
            i += 2
            continue
        if text[i] == "`":
            j = i
            while j < len(text) and text[j] == "`":
                j += 1
            ticks = text[i:j]
            k = text.find(ticks, j)
            while k != -1 and k + len(ticks) < len(text) and text[k + len(ticks)] == "`":
                k = text.find(ticks, k + len(ticks) + 1)
            if k == -1:
                i = j
                continue
            spans.append((i, k + len(ticks)))
            i = k + len(ticks)
            continue
        i += 1
    for m in re.finditer(r"\]\([^)\s]*(?:\s+\"[^\"]*\")?\)|<[^<>\s][^<>]*>", text):
        spans.append(m.span())
    return spans


def split_line(line):
    hard = ""
    body = line
    if body.endswith("  ") and body.strip():
        hard = "  "
        body = body.rstrip(" ")
    elif body.endswith("\\") and not body.endswith("\\\\"):
        hard = "\\"
        body = body[:-1]
    qm = QUOTE.match(body)
    qprefix = qm.group(1) if qm else ""
    rest = body[len(qprefix):]
    lm = LIST_ITEM.match(rest)
    if lm:
        cont = qprefix + " " * len(lm.group(0))
        lead = len(qprefix) + len(lm.group(0))
    else:
        ws = len(rest) - len(rest.lstrip(" "))
        cont = qprefix + " " * ws
        lead = len(qprefix) + ws
    spans = protected_spans(body)

    def admissible(pos, text):
        if pos <= lead or text[pos] != " ":
            return False
        if any(a <= pos < b for a, b in spans):
            return False
        nxt = text[pos + 1:].lstrip(" ")
        if not nxt or BLOCK_START.match(nxt):
            return False
        return bool(text[:pos].strip())

    out = []
    first = True
    text = body
    offset = 0  # position of `text` inside `body`
    while True:
        limit = WIDTH if first else WIDTH  # all segments use the same limit (prefix already included)
        prefix = "" if first else cont
        full = prefix + text
        if len(full) <= WIDTH:
            out.append(full)
            break
        best = None
        for pos in range(len(text) - 1, 0, -1):
            if len(prefix) + pos <= limit and admissible_rel(pos, text, offset, admissible, body, len(prefix), lead, first):
                best = pos
                break
        if best is None:
            out.append(full)
            break
        out.append(prefix + text[:best].rstrip(" "))
        skip = best
        while skip < len(text) and text[skip] == " ":
            skip += 1
        offset += skip
        text = text[skip:]
        first = False
    out[-1] += hard
    return out


def admissible_rel(pos, text, offset, admissible, body, plen, lead, first):
    return admissible(offset + pos, body)


def flagged():
    res = subprocess.run(["npx", "-y", "markdownlint-cli2@0.14.0"], cwd=ROOT, capture_output=True, text=True)
    hits = {}
    for line in (res.stdout + res.stderr).splitlines():
        m = re.match(r"^(.+?):(\d+)(?::\d+)? MD013/", line)
        if m:
            hits.setdefault(m.group(1), set()).add(int(m.group(2)))
    return hits


def main():
    hits = flagged()
    changed = 0
    stuck = []
    for f, nums in sorted(hits.items()):
        p = ROOT / f
        lines = p.read_text(encoding="utf-8").split("\n")
        new = []
        for i, line in enumerate(lines, 1):
            if i in nums:
                parts = split_line(line)
                if len(parts) == 1:
                    stuck.append(f"{f}:{i}")
                else:
                    changed += 1
                new.extend(parts)
            else:
                new.append(line)
        p.write_text("\n".join(new), encoding="utf-8")
    print(f"reflowed {changed} line(s); {len(stuck)} left unchanged")
    for s in stuck:
        print("  stuck:", s)


if __name__ == "__main__":
    main()
