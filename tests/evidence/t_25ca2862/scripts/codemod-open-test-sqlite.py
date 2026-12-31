"""One-off codemod (t_25ca2862): route every hand-rolled temp-file test DB
connection through tests/helpers/test-sqlite.ts::openTestSqlite.

Rewrites   X = new Database(ARG);\n  X.exec('PRAGMA foreign_keys = ON;');
into       X = openTestSqlite(ARG);
(':memory:' DBs are left alone: they never fsync), adds the import, and drops
`import Database from 'better-sqlite3'` when it is no longer referenced.
Usage: python3 codemod-open-test-sqlite.py <apps/services/api dir>
"""
import os
import re
import sys

api = sys.argv[1]
tests = os.path.join(api, "tests")
pat = re.compile(
    r"new Database\(((?!['\"]:memory:)[^)]*)\);\n([ \t]*)(\w+)\.exec\('PRAGMA foreign_keys = ON;'\);\n"
)
changed = []
for root, _, files in os.walk(tests):
    for f in files:
        if not f.endswith(".ts"):
            continue
        p = os.path.join(root, f)
        if p.endswith(os.path.join("helpers", "test-sqlite.ts")):
            continue
        src = open(p, encoding="utf8").read()
        new, n = pat.subn(lambda m: f"openTestSqlite({m.group(1)});\n", src)
        if n == 0:
            continue
        rel = os.path.relpath(os.path.join(tests, "helpers", "test-sqlite"), root)
        if not rel.startswith("."):
            rel = "./" + rel
        imp = f"import {{ openTestSqlite }} from '{rel}';\n"
        # insert after the last top-level import line
        lines = new.split("\n")
        last = max(i for i, l in enumerate(lines) if l.startswith("import ") or l.startswith("} from "))
        lines.insert(last + 1, imp.rstrip("\n"))
        new = "\n".join(lines)
        body_wo_import = re.sub(r"^import Database from 'better-sqlite3';\n", "", new, flags=re.M)
        if not re.search(r"\bDatabase\b", body_wo_import):
            new = body_wo_import
        open(p, "w", encoding="utf8").write(new)
        changed.append((os.path.relpath(p, api), n))
for c in sorted(changed):
    print(f"{c[1]}\t{c[0]}")
print(f"files: {len(changed)}, sites: {sum(n for _, n in changed)}")
