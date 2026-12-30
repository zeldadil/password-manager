#!/usr/bin/env python3
"""QA r1 mutant harness for t_86bf8a0d (PR #224) — reviewer-side, not part of the PR.

Usage: python3 qa-mutants.py <repo-root> <out-file> [runs]
Each mutant replaces exactly one occurrence of an anchor (asserted), runs
tests/resources-list-order.test.ts (and openapi.test.ts for doc mutants),
records vitest's own "Tests" line and the failing test titles, restores the
file byte-exact and asserts the restore.
"""
import re
import shutil
import subprocess
import sys
from pathlib import Path

root = Path(sys.argv[1]).resolve()
out = Path(sys.argv[2]).resolve()
runs = int(sys.argv[3]) if len(sys.argv) > 3 else 1
api = root / "apps/services/api"
SRC = "apps/services/api/src/routes/resources.ts"
OAS = "apps/services/api/openapi.json"
ADR = "architecture/adr/ADR-004-api-contract.yaml"

ORDER = "orderBy: [sql`${resources.name} COLLATE NOCASE ASC`, asc(resources.id)],"
ORDER_LIST = "[sql`${resources.name} COLLATE NOCASE ASC`, asc(resources.id)]"
ROWS_RET = "      return reply.code(200).send({\n        data: await Promise.all(rows.map(toDTO)),"
JS_SORT = (
    "      rows.sort((a, b) => { const fa = a.name.replace(/[A-Z]/g, (c) => c.toLowerCase());"
    " const fb = b.name.replace(/[A-Z]/g, (c) => c.toLowerCase());"
    " return fa < fb ? -1 : fa > fb ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });\n"
)

MUTANTS = [
    ("Q1 upper() fold instead of NOCASE ('_' moves after letters)", SRC, ORDER,
     "orderBy: [sql`upper(${resources.name}) ASC`, asc(resources.id)],", ["tests/resources-list-order.test.ts"]),
    ("Q2 lower() fold instead of NOCASE (ASCII-equivalent, expected to survive)", SRC, ORDER,
     "orderBy: [sql`lower(${resources.name}) ASC`, asc(resources.id)],", ["tests/resources-list-order.test.ts"]),
    ("Q3 no SQL ORDER BY, sort each page in JS (order applied after pagination)", SRC, ORDER, "", None),
    ("Q4 ORDER BY dropped whenever a filter[search] or filter[tag] is present", SRC, ORDER,
     f"orderBy: searchClause || tagId !== null ? undefined : {ORDER_LIST},", ["tests/resources-list-order.test.ts"]),
    ("Q5 ORDER BY dropped only for filter[search]", SRC, ORDER,
     f"orderBy: searchClause ? undefined : {ORDER_LIST},", ["tests/resources-list-order.test.ts"]),
    ("Q6 ORDER BY dropped only for filter[tag]", SRC, ORDER,
     f"orderBy: tagId !== null ? undefined : {ORDER_LIST},", ["tests/resources-list-order.test.ts"]),
    ("Q7 ORDER BY dropped only for include_deleted=true", SRC, ORDER,
     f"orderBy: includeDeleted ? undefined : {ORDER_LIST},", ["tests/resources-list-order.test.ts"]),
    ("Q8 ORDER BY rowid (insertion order)", SRC, ORDER,
     "orderBy: [sql`rowid`],", ["tests/resources-list-order.test.ts"]),
    ("Q9 ORDER BY dropped only when no filter at all", SRC, ORDER,
     f"orderBy: !searchClause && tagId === null && !includeDeleted ? undefined : {ORDER_LIST},",
     ["tests/resources-list-order.test.ts"]),
    ("D1 served openapi.json: default-order paragraph removed", OAS,
     "\\n\\nDefault order (architect decision, t_86bf8a0d): `name` ascending,\\ncase-insensitive (SQLite `COLLATE NOCASE`, which folds ASCII A-Z only),\\nthen `id` ascending as the tie-breaker. This is a total order: it is the\\nsame with or without filters, page boundaries are stable, and a row does\\nnot move when its secret is re-encrypted (fresh IV, ADR-010 §2). No sort\\nparameter is offered.\\n",
     "\\n", ["tests/resources-list-order.test.ts", "tests/openapi.test.ts"]),
]


def run_tests(files):
    cmd = ["npx", "vitest", "run", *files]
    p = subprocess.run(cmd, cwd=api, capture_output=True, text=True)
    txt = re.sub(r"\x1b\[[0-9;]*m", "", p.stdout + p.stderr)
    tests = [l.strip() for l in txt.splitlines() if re.search(r"^\s+Tests\s", l)]
    fails = sorted({l.strip() for l in txt.splitlines() if re.match(r"^\s*(×|FAIL)\s", l)})
    timeouts = txt.count("timed out")
    return p.returncode, (tests[-1] if tests else "NO TESTS LINE"), fails, timeouts


lines = [f"QA r1 mutants t_86bf8a0d — runs per mutant: {runs}"]
rc, t, f, to = run_tests(["tests/resources-list-order.test.ts", "tests/openapi.test.ts"])
lines.append(f"== baseline: exit={rc} {t} timeouts={to}")
for name, rel, anchor, repl, files in MUTANTS:
    path = root / rel
    orig = path.read_bytes()
    text = orig.decode()
    n = text.count(anchor)
    if n != 1:
        lines.append(f"== {name}: ANCHOR COUNT {n} — NOT APPLIED")
        continue
    if name.startswith("Q3"):
        assert text.count(ROWS_RET) == 1, "Q3 return anchor"
        text = text.replace(anchor, "", 1).replace(ROWS_RET, JS_SORT + ROWS_RET, 1)
        files = ["tests/resources-list-order.test.ts"]
    else:
        text = text.replace(anchor, repl, 1)
    path.write_text(text)
    try:
        killed = 0
        last = None
        for _ in range(runs):
            last = run_tests(files)
            if last[0] != 0:
                killed += 1
        rc, t, f, to = last
        lines.append(f"== {name}: killed {killed}/{runs} — last: {t} timeouts={to}")
        lines.extend(f"     {x}" for x in f[:20])
    finally:
        path.write_bytes(orig)
    assert path.read_bytes() == orig, f"restore failed for {rel}"
st = subprocess.run(["git", "status", "--porcelain"], cwd=root, capture_output=True, text=True).stdout
lines.append(f"git status --porcelain after run: {'CLEAN' if not st.strip() else st}")
out.write_text("\n".join(lines) + "\n")
print("\n".join(lines))
