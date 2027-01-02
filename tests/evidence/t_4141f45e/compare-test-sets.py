#!/usr/bin/env python3
"""t_4141f45e — same tests on the same engines: compare two Playwright JSON reports.

usage: compare-test-sets.py <before report.json> <after report.json>
Prints the number of (project, file, describe path, title) entries per project in each
report, the entries only in one of them, and the status counts. Exit 1 if the sets differ.
"""
import json, sys
from collections import Counter

def walk(suite, path, out):
    for s in suite.get("suites", []) or []:
        walk(s, path + ([s["title"]] if s.get("title") else []), out)
    for spec in suite.get("specs", []) or []:
        for t in spec.get("tests", []) or []:
            p = [x for x in path if x != spec["file"]]
            out.append(((t["projectName"], spec["file"], " > ".join(p), spec["title"]), t["status"]))
    return out

def load(f):
    r = json.load(open(f))
    return walk(r, [], [])

a, b = load(sys.argv[1]), load(sys.argv[2])
ka, kb = Counter(k for k, _ in a), Counter(k for k, _ in b)
for name, c in (("before", ka), ("after", kb)):
    per = Counter(k[0] for k in c.elements())
    print(f"{name}: {sum(c.values())} tests; per project {dict(sorted(per.items()))}")
    st = Counter(s for _, s in (a if name == "before" else b))
    print(f"{name}: statuses {dict(st)}")
only_a = sorted((ka - kb).elements()); only_b = sorted((kb - ka).elements())
print(f"only before: {len(only_a)}"); [print("  -", x) for x in only_a]
print(f"only after: {len(only_b)}"); [print("  +", x) for x in only_b]
print("SAME TEST SET" if not only_a and not only_b else "TEST SETS DIFFER")
sys.exit(0 if not only_a and not only_b else 1)
