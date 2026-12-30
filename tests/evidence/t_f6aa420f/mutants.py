#!/usr/bin/env python3
"""t_f6aa420f — negative controls for the filter[tag] specs.

Each mutant does an exact-one-match replacement in a source file, runs the
three filter[tag] spec files, records vitest's own `Tests` line and the failing
test names (KILLED = suite red, SURVIVED = suite green), then restores the file
from its saved bytes. `git status --porcelain` on the mutated files is checked
at the end.

  Q1   = QA's mutant from t_6c134a63 (attachment 385), copied verbatim: the tag
         filter is applied AFTER pagination (JS post-filter of the fetched
         page). Run --q1-runs times (default 10): each run registers fresh
         users, so resource ids — hence the DB scan order — are new each time.
  N1-5 = the padded-id decision (no trim for filter[tag]).

Usage:  python3 mutants.py <repo-root> <abs-out-file> [--q1-runs N] [--only-q1]
Works on any checkout (used on master too, to show Q1 survival there).
"""
import pathlib, re, subprocess, sys, datetime

root = pathlib.Path(sys.argv[1]).resolve()
out = pathlib.Path(sys.argv[2])
q1_runs = int(sys.argv[sys.argv.index('--q1-runs') + 1]) if '--q1-runs' in sys.argv else 10
only_q1 = '--only-q1' in sys.argv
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
TAG_NOTRIM = "return { field, operator: 'eq', value: rest, raw };"
TAG_TRIM = "return { field, operator: 'eq', value: rest.trim(), raw };"
ARR_NOTRIM = "        strings.push(item);\n"
ARR_TRIM = "        strings.push(item.trim());\n"
ROUTE_V = "const value = tagClauses[0]!.value;"
ROUTE_V_TRIM = "const value = tagClauses[0]!.value.trim();"

Q1 = ('Q1 tag filter applied AFTER pagination (JS post-filter of the page)', [(R, PUSH, ''), (R, FIND, POSTPAGE)])
NS = [
    ('N1 api parser trims the tag value again (rest.trim())', [(Q, TAG_NOTRIM, TAG_TRIM)]),
    ('N2 api parseFilters trims each array-form clause again', [(Q, ARR_NOTRIM, ARR_TRIM)]),
    ('N3 route trims the tag value before validating it', [(R, ROUTE_V, ROUTE_V_TRIM)]),
    ('N4 shared mirror only: tag value trimmed again', [(S, TAG_NOTRIM, TAG_TRIM)]),
    ('N5 api parser fully back to master (both trims)', [(Q, TAG_NOTRIM, TAG_TRIM), (Q, ARR_NOTRIM, ARR_TRIM)]),
]


def run_tests():
    p = subprocess.run(['npx', 'vitest', 'run', *TESTS], cwd=api, capture_output=True, text=True)
    log = re.sub(r'\x1b\[[0-9;]*m', '', p.stdout + p.stderr)
    summ = [l.strip() for l in log.splitlines() if re.match(r'^ +Tests ', l)]
    fails = [l.strip() for l in log.splitlines() if re.match(r'^ +(×|✗)', l)]
    return p.returncode, (summ[-1] if summ else 'NO SUMMARY'), fails


def apply(edits):
    saved = {}
    for path, old, new in edits:
        if path not in saved:
            saved[path] = path.read_bytes()
        text = path.read_text()
        n = text.count(old)
        if n != 1:
            for pth, b in saved.items():
                pth.write_bytes(b)
            return None, f'pattern matched {n} times in {path.relative_to(root)}'
        path.write_text(text.replace(old, new))
    return saved, None


def log(line=''):
    print(line, flush=True)
    with out.open('a') as f:
        f.write(line + '\n')


out.write_text('')
head = subprocess.run(['git', 'rev-parse', '--short', 'HEAD'], cwd=root, capture_output=True, text=True).stdout.strip()
log(f't_f6aa420f mutants — {datetime.datetime.now(datetime.timezone.utc):%Y-%m-%dT%H:%M:%SZ} — HEAD {head} — {root.name}')
plan = [Q1] * q1_runs + ([] if only_q1 else NS)
tally = {}
for i, (name, edits) in enumerate(plan):
    saved, err = apply(edits)
    if err:
        log(f'{name}: NOT APPLIED ({err})')
        continue
    try:
        code, summ, fails = run_tests()
    finally:
        for pth, b in saved.items():
            pth.write_bytes(b)
    verdict = 'KILLED' if code != 0 else 'SURVIVED'
    tally.setdefault(name, []).append(verdict)
    label = f'{name} [run {len(tally[name])}]' if name == Q1[0] else name
    log(f'{label}: {verdict} - exit {code} - {summ}')
    for f in fails[:8]:
        log(f'    {f}')

log()
for name, vs in tally.items():
    log(f'TALLY {name}: {vs.count("KILLED")}/{len(vs)} killed')
st = subprocess.run(['git', 'status', '--porcelain', '--', str(R), str(Q), str(S)], cwd=root, capture_output=True, text=True).stdout
log(f'mutated files restored: {"OK" if st.strip() == "" else "DIFF! " + st}')
code, summ, _ = run_tests()
log(f'unmutated control: exit {code} - {summ}')
