#!/usr/bin/env python3
"""QA independent mutants for t_f6aa420f / PR #219 (run on origin/master + PR merge).

Each mutant: exact-one-match replace, run the 3 filter[tag] spec files, record
vitest Tests line + failing test names, restore bytes. A kill only counts if a
failing test is one of the specs named in `expect` (no 'timed out' noise).
"""
import pathlib, re, subprocess, sys, datetime

root = pathlib.Path(sys.argv[1]).resolve()
out = pathlib.Path(sys.argv[2])
q1_runs = int(sys.argv[3]) if len(sys.argv) > 3 else 10
api = root / 'apps/services/api'
R = api / 'src/routes/resources.ts'
Q = api / 'src/middleware/query-parse.ts'
S = root / 'packages/shared/src/query.ts'
TESTS = ['tests/resources-filter-tag.test.ts', 'tests/query.test.ts', 'tests/resources-helpers.test.ts']

PUSH = "      if (tagId !== null) conditions.push(buildTagCondition(vault.id, tagId));\n"
FIND = """      const rows = await db.query.resources.findMany({
        where: and(...conditions),
        limit: q.pagination.limit,
        offset: q.pagination.offset,
      });
"""
POSTPAGE = """      const rows0 = await db.query.resources.findMany({
        where: and(...conditions),
        limit: q.pagination.limit,
        offset: q.pagination.offset,
      });
      let rows = rows0;
      if (tagId !== null) {
        const tagged = await db.select({ id: resourceTags.resourceId }).from(resourceTags)
          .innerJoin(tags, eq(tags.id, resourceTags.tagId))
          .where(and(eq(resourceTags.tagId, tagId), eq(tags.vaultId, vault.id), isNull(tags.deletedAt)));
        const set = new Set(tagged.map((x) => x.id));
        rows = rows0.filter((r) => set.has(r.id));
      }
"""
PAG = 'per_page='  # the vitest × line carries the test name, not the describe title
PAD = 'a padded tag id is refused'
MUTANTS = [
    ('M1 api parseFilters: string form trimmed again', [(Q, 'if (raw.trim().length > 0) strings.push(raw);', 'if (raw.trim().length > 0) strings.push(raw.trim());')], ['string form', 'byte for byte']),
    ('M2 api parseFilters: object form value trimmed again', [(Q, 'strings.push(`${field}:${val}`);', 'strings.push(`${field}:${val.trim()}`);')], ['object form', PAD]),
    ('M3 api search term no longer trimmed', [(Q, "    const value = rest.trim();\n    if (value.length === 0) return null;\n    return { field, operator: 'contains'", "    const value = rest;\n    if (value.length === 0) return null;\n    return { field, operator: 'contains'")], ['search']),
    ('M4 api operator-field value no longer trimmed', [(Q, 'const value = rest.slice(secondColon + 1).trim();', 'const value = rest.slice(secondColon + 1);')], ['operator fields']),
    ('M5 api field name no longer trimmed', [(Q, 'const field = raw.slice(0, firstColon).trim();', 'const field = raw.slice(0, firstColon);')], ['']),
    ('M6 shared mirror only: object form value trimmed', [(S, 'strings.push(`${field}:${val}`);', 'strings.push(`${field}:${val.trim()}`);')], ['byte for byte']),
    ('M7 shared mirror only: string form trimmed', [(S, 'if (raw.trim().length > 0) strings.push(raw);', 'if (raw.trim().length > 0) strings.push(raw.trim());')], ['byte for byte']),
]
Q1 = ('Q1 tag filter AFTER pagination (verbatim from attachment 385 / PR mutants.py)', [(R, PUSH, ''), (R, FIND, POSTPAGE)], [PAG])
# Adversarial scan orders: the same Q1 bug, with the scan order FORCED so that
# one tag's rows come first (name asc => 'P one','P two','Q ...'; desc => Q first).
OB = "        where: and(...conditions),\n        limit: q.pagination.limit,\n        offset: q.pagination.offset,\n      });\n      let rows = rows0;"
def forced(direction):
    return OB.replace('        limit:', f'        orderBy: (r, {{ {direction} }}) => [{direction}(r.name)],\n        limit:', 1)
MUTANTS = [
    ('Q1-Pfirst Q1 + scan forced to P rows first (name asc)', [(R, PUSH, ''), (R, FIND, POSTPAGE), (R, OB, forced('asc'))], ['tag Q']),
    ('Q1-Qfirst Q1 + scan forced to Q rows first (name desc)', [(R, PUSH, ''), (R, FIND, POSTPAGE), (R, OB, forced('desc'))], ['tag P']),
] + MUTANTS


def run_tests():
    p = subprocess.run(['npx', 'vitest', 'run', *TESTS], cwd=api, capture_output=True, text=True)
    log = re.sub(r'\x1b\[[0-9;]*m', '', p.stdout + p.stderr)
    summ = [l.strip() for l in log.splitlines() if re.match(r'^ +Tests ', l)]
    fails = [l.strip() for l in log.splitlines() if re.match(r'^ +(×|✗) ', l)]
    timeouts = 'timed out' in log
    return p.returncode, (summ[-1] if summ else 'NO SUMMARY'), fails, timeouts, log


def apply(edits):
    saved = {}
    for path, old, new in edits:
        saved.setdefault(path, path.read_bytes())
        text = path.read_text()
        n = text.count(old)
        if n != 1:
            for pth, b in saved.items():
                pth.write_bytes(b)
            return None, f'SED DID NOT APPLY: matched {n} times in {path.relative_to(root)}'
        path.write_text(text.replace(old, new))
    return saved, None


def log(line=''):
    print(line, flush=True)
    with out.open('a') as f:
        f.write(line + '\n')


out.write_text('')
head = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=root, capture_output=True, text=True).stdout.strip()
log(f'QA t_f6aa420f mutants - {datetime.datetime.now(datetime.timezone.utc):%Y-%m-%dT%H:%M:%SZ} - HEAD {head} (origin/master b58b858 + PR #219 head 105e1f6 merged)')
code, summ, _, to, _ = run_tests()
log(f'control (unmutated) before: exit {code} - {summ} - timeouts={to}')
plan = [Q1] * q1_runs + MUTANTS
tally = {}
for name, edits, expect in plan:
    saved, err = apply(edits)
    if err:
        log(f'{name}: {err}')
        continue
    try:
        code, summ, fails, to, _ = run_tests()
    finally:
        for pth, b in saved.items():
            pth.write_bytes(b)
    hit = [f for f in fails if any(e in f for e in expect)]
    if code == 0:
        v = 'SURVIVED'
    elif hit and not to:
        v = 'KILLED'
    else:
        v = f'RED-BUT-UNATTRIBUTED (timeouts={to})'
    tally.setdefault(name, []).append(v)
    lab = f'{name} [run {len(tally[name])}]' if name == Q1[0] else name
    log(f'{lab}: {v} - exit {code} - {summ}')
    for f in fails[:10]:
        log(f'    {f}')
log()
for name, vs in tally.items():
    log(f'TALLY {name}: {vs.count("KILLED")}/{len(vs)} killed')
st = subprocess.run(['git', 'status', '--porcelain', '--', str(R), str(Q), str(S)], cwd=root, capture_output=True, text=True).stdout
log(f'mutated files restored: {"OK" if st.strip() == "" else "DIFF! " + st}')
code, summ, _, to, _ = run_tests()
log(f'control (unmutated) after: exit {code} - {summ} - timeouts={to}')
