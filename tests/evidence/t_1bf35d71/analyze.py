#!/usr/bin/env python3
"""t_1bf35d71 — masked view of the refs/pull-only gitleaks findings.
Reads raw/all-refs-unredacted.json (never published). Writes:
  out/findings.tsv        one line per finding, value replaced by len+sha256 (publishable)
  raw/context.txt         source context with every token-like run masked (for the classifier, not published)
"""
import json, hashlib, math, re, subprocess, collections, sys
R = 'raw/repo.git'
DEAD_TG = '62fe6fe5053a50ec0570f5845ccd0ad39ea048c24239ae677c8eaa9a082e4aff'
f = json.load(open('raw/all-refs-unredacted.json'))
red = json.load(open('raw/all-refs.json'))
assert len(f) == len(red), (len(f), len(red))

def git(*a):
    return subprocess.run(['git', '-C', R, *a], capture_output=True, text=True).stdout

def ent(s):
    c = collections.Counter(s); n = len(s)
    return -sum(v / n * math.log2(v / n) for v in c.values()) if n else 0

def cls(s):
    o = ''
    if re.search('[a-z]', s): o += 'a'
    if re.search('[A-Z]', s): o += 'A'
    if re.search('[0-9]', s): o += '9'
    if re.search('[^A-Za-z0-9]', s): o += '+'
    return o

VAL = re.compile(r'''(?i)(api[_-]?key|secret|token|password|passwd|pwd|client[_-]?secret)(\s*[=:]\s*['"]?)([A-Za-z0-9_./=+\-]{16,})''')
TOKISH = re.compile(r'[A-Za-z0-9_./=+\-:]{16,}')

def shape(v):
    return f'<len={len(v)} cls={cls(v)} H={ent(v):.2f} sha256={hashlib.sha256(v.encode()).hexdigest()[:12]}>'

refcache = {}
def refs_for(c):
    if c not in refcache:
        heads = git('for-each-ref', '--contains', c, '--format=%(refname)', 'refs/heads', 'refs/tags').split()
        pulls = git('for-each-ref', '--contains', c, '--format=%(refname:short)', 'refs/pull').split()
        refcache[c] = (heads, sorted(set(p.split('/')[1] for p in pulls), key=int))
    return refcache[c]

rows = []
ctx = open('raw/context.txt', 'w')
for i, x in enumerate(sorted(f, key=lambda x: (x['Date'], x['Commit'], x['File'], x['StartLine']))):
    c, fn, ln, rule, sec = x['Commit'], x['File'], x['StartLine'], x['RuleID'], x['Secret']
    heads, pulls = refs_for(c)
    if rule == 'generic-api-key':
        m = VAL.search(sec)
        key, value = (m.group(1), m.group(3)) if m else ('?', sec)
    else:
        key, value = '-', sec
    fp = hashlib.sha256(value.encode()).hexdigest()
    rows.append(dict(n=i + 1, commit=c, date=x['Date'][:10], file=fn, line=ln, rule=rule, key=key,
                     len=len(value), cls=cls(value), H=round(ent(value), 2), sha256=fp,
                     dead_tg=(fp == DEAD_TG), heads=len(heads), pulls=','.join(pulls),
                     msg=git('log', '-1', '--format=%s', c).strip()[:90]))
    blob = git('show', f'{c}:{fn}').splitlines()
    ctx.write(f'\n=== #{i+1} {c[:10]} {fn}:{ln} {rule} key={key} {shape(value)} heads={len(heads)} pulls={pulls}\n')
    for j in range(max(0, ln - 5), min(len(blob), ln + 4)):
        s = blob[j]
        s = VAL.sub(lambda m: m.group(1) + m.group(2) + shape(m.group(3)), s)
        s = TOKISH.sub(lambda m: m.group(0) if m.group(0).startswith('<len=') or re.fullmatch(r'[A-Za-z_.:/\-]+', m.group(0)) else shape(m.group(0)), s)
        ctx.write(f'{"»" if j + 1 == ln else " "}{j+1:5d}| {s[:220]}\n')
ctx.close()
cols = ['n', 'commit', 'date', 'file', 'line', 'rule', 'key', 'len', 'cls', 'H', 'sha256', 'dead_tg', 'heads', 'pulls', 'msg']
with open('out/findings.tsv', 'w') as o:
    o.write('\t'.join(cols) + '\n')
    for r in rows:
        o.write('\t'.join(str(r[k]) for k in cols) + '\n')
print('findings', len(rows), collections.Counter(r['rule'] for r in rows))
print('commits', len({r['commit'] for r in rows}), 'on any head/tag:', sum(1 for r in rows if r['heads']))
print('distinct values', len({r['sha256'] for r in rows}))
print('pulls', sorted({p for r in rows for p in r['pulls'].split(',')}, key=int))
