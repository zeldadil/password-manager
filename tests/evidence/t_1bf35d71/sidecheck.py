#!/usr/bin/env python3
"""t_1bf35d71 — side check: non-generic hits of gitleaks' DEFAULT rules on refs/pull-only commits (value never printed).
Also: set equality of the 36 (all-refs scan) vs the pull-only scan."""
import json, hashlib, subprocess, re
R = 'raw/repo.git'
fp = lambda x: f"{x['Commit']}:{x['File']}:{x['RuleID']}:{x['StartLine']}"
a = {fp(x) for x in json.load(open('raw/all-refs.json'))}
b = {fp(x) for x in json.load(open('raw/pullonly-repo-baseline.json'))}
print('all-refs 36 == pull-only-with-baseline set:', a == b, len(a), len(b))
# re-run default rules unredacted on the non-generic hits only, to fingerprint them
d = json.load(open('raw/pullonly-default.json'))
for x in d:
    if x['RuleID'] == 'generic-api-key':
        continue
    line = subprocess.run(['git', '-C', R, 'show', f"{x['Commit']}:{x['File']}"], capture_output=True, text=True).stdout.splitlines()[x['StartLine'] - 1]
    masked = re.sub(r'[A-Za-z0-9_\-+/=.:]{16,}', lambda m: f'<len={len(m.group(0))}>', line)[:160]
    print(f"{x['RuleID']:24} {x['Commit'][:8]} {x['File']}:{x['StartLine']}  | {masked.strip()}")
