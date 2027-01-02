#!/usr/bin/env bash
# t_1bf35d71 — which refs/pull/* kinds (head vs merge) carry the 10 commits, and pull-only commit volume per kind.
cd "$(dirname "$0")"
R=raw/repo.git
echo "refs/pull/*/head : $(git -C $R for-each-ref 'refs/pull/*/head' | wc -l)"
echo "refs/pull/*/merge: $(git -C $R for-each-ref 'refs/pull/*/merge' | wc -l)"
echo "pull-only commits via head refs only : $(git -C $R rev-list --count --glob='refs/pull/*/head' --not --branches --tags)"
echo "pull-only commits via merge refs only: $(git -C $R rev-list --count --glob='refs/pull/*/merge' --not --branches --tags --glob='refs/pull/*/head')"
python3 - <<'EOF'
import json, subprocess
cs = sorted({x['Commit'] for x in json.load(open('raw/all-refs.json'))})
for c in cs:
    refs = subprocess.run(['git', '-C', 'raw/repo.git', 'for-each-ref', '--contains', c, '--format=%(refname)', 'refs/pull'], capture_output=True, text=True).stdout.split()
    st = subprocess.run(['gh', 'pr', 'view', refs[0].split('/')[2], '-R', 'zeldadil/password-manager', '--json', 'number,state,title'], capture_output=True, text=True).stdout.strip()
    print(c[:10], refs, st[:140])
EOF
