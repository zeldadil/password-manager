#!/usr/bin/env python3
"""t_1bf35d71 — decide the *kind* of each generic-api-key value without publishing literals.
A value that is a JS/TS identifier, member expression or call is code, not a credential, and is printed.
A quoted/prose literal is printed only as a shape + keyword flags.
"""
import json, re, hashlib, subprocess
f = json.load(open('raw/all-refs-unredacted.json'))
VAL = re.compile(r'''(?i)(api[_-]?key|secret|token|password|passwd|pwd|client[_-]?secret)(\s*[=:]\s*)(['"]?)([A-Za-z0-9_./=+\-]{16,})''')
IDENT = re.compile(r'^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$')
WORDS = ['synthetic', 'test', 'example', 'fake', 'dummy', 'dev', 'insecure', 'fallback', 'changeme', 'placeholder', 'mutant', 'qa']
out = []
for x in sorted(f, key=lambda x: (x['Date'], x['Commit'], x['File'], x['StartLine'])):
    if x['RuleID'] != 'generic-api-key':
        continue
    m = VAL.search(x['Secret'])
    q, v = m.group(3), m.group(4)
    line = subprocess.run(['git', '-C', 'raw/repo.git', 'show', f"{x['Commit']}:{x['File']}"],
                          capture_output=True, text=True).stdout.splitlines()[x['StartLine'] - 1]
    after = line[line.find(v) + len(v): line.find(v) + len(v) + 1] if v in line else '?'
    # the identifier may continue past the rule's 16+ char class (e.g. "process.env.JWT_SECRET" fully matched)
    full = re.match(r'[\w$.]*', line[line.find(v):]).group(0) if v in line else v
    if not q and IDENT.match(v):
        kind = 'call' if after == '(' else 'identifier/member-expr'
        shown = full + ('(…)' if after == '(' else '')
    else:
        kind = 'quoted-literal' if q else 'prose/unquoted'
        flags = [w for w in WORDS if w in v.lower()]
        shown = f'<literal len={len(v)} words={flags} sha256={hashlib.sha256(v.encode()).hexdigest()[:12]}>'
    out.append(f"{x['Commit'][:8]} {x['File']}:{x['StartLine']} key={m.group(1)} kind={kind} value={shown}")
print('\n'.join(out))
