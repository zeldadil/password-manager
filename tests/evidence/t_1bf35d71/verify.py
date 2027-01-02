#!/usr/bin/env python3
"""t_1bf35d71 — checks on the 3 literal values + liveness of the dead Telegram value. Prints no value."""
import json, re, hashlib, subprocess, urllib.request, urllib.error
R = 'raw/repo.git'
f = json.load(open('raw/all-refs-unredacted.json'))
VAL = re.compile(r'''(?i)(api[_-]?key|secret|token|password|passwd|pwd|client[_-]?secret)(\s*[=:]\s*)(['"]?)([A-Za-z0-9_./=+\-]{16,})''')
sha = lambda s: hashlib.sha256(s.encode()).hexdigest()
master = subprocess.run(['git', '-C', R, 'rev-parse', 'refs/heads/master'], capture_output=True, text=True).stdout.strip()

def grep_master(v):
    r = subprocess.run(['git', '-C', R, 'grep', '-c', '-F', '-e', v, master], capture_output=True, text=True)
    return [l.split(':', 1)[1].rsplit(':', 1)[0] for l in r.stdout.splitlines()]

def grep_all_history(v):
    r = subprocess.run(['git', '-C', R, 'log', '--all', '--format=%h', '-S', v], capture_output=True, text=True)
    return len(r.stdout.split())

seen = set()
for x in f:
    if x['RuleID'] == 'generic-api-key':
        m = VAL.search(x['Secret']); q, v = m.group(3), m.group(4)
        if (q or not re.match(r'^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$', v)) and v not in seen:
            seen.add(v)
            print(f"literal {x['Commit'][:8]} {x['File']}:{x['StartLine']} sha256={sha(v)[:12]} "
                  f"in master tree: {grep_master(v) or 'no'} ; commits adding/removing it (all refs): {grep_all_history(v)}")
# ADR-008:239 is prose: confirm the matched run is the two words of the sentence
print('ADR-008:239 matched run == "environment/secret":', sha('environment/secret') in {sha(s) for s in seen})
# Telegram: every hit must be the revoked value; probe liveness once, print the HTTP code only
tg = {x['Secret'] for x in f if x['RuleID'] == 'telegram-token'}
print('telegram distinct values:', len(tg), [sha(t)[:12] for t in tg])
for t in tg:
    try:
        code = urllib.request.urlopen(f'https://api.telegram.org/bot{t}/getMe', timeout=20).status
    except urllib.error.HTTPError as e:
        code = e.code
    print('getMe HTTP', code, '(401 = revoked)')
