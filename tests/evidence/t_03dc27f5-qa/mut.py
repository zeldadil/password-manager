#!/usr/bin/env python3
"""mut.py <file> <mode> <old> <new>  — mode: replace (exactly one occurrence) | append (new appended)."""
import sys
f, mode, old, new = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
s = open(f, encoding="utf-8").read()
if mode == "append":
    s = s + new
else:
    n = s.count(old)
    if n != 1:
        print(f"SED DID NOT APPLY: {n} occurrences of {old!r} in {f}")
        sys.exit(3)
    s = s.replace(old, new)
open(f, "w", encoding="utf-8").write(s)
