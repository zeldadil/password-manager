#!/usr/bin/env bash
# t_1bf35d71 — pre-publish guard: out/ + scripts must contain no matched secret value.
cd "$(dirname "$0")"
GL=${GL:-/home/sap/.hermes/profiles/qa/cache/scratch/rv301/gl8243/gitleaks}
P=pub
rm -rf "$P"
mkdir -p $P/out
cp out/* $P/out/ && cp REPORT.txt run-all.sh scan.sh analyze.py kinds.py verify.py pullonly.sh sidecheck.py refkinds.sh baseline-reach.sh guard.sh $P/
echo "files: $(find $P -type f | wc -l)"
$GL detect --no-git --source $P -c raw/gitleaks.toml --no-banner --redact > raw/guard1.log 2>&1; echo "repo config on payload: exit=$? $(grep -oE 'leaks found: [0-9]+|no leaks found' raw/guard1.log)"
$GL detect --no-git --source $P --no-banner --redact > raw/guard2.log 2>&1; echo "default rules on payload: exit=$? $(grep -oE 'leaks found: [0-9]+|no leaks found' raw/guard2.log)"
# exact-value check: every Secret matched by the scans must be absent from the payload
python3 - "$P" <<'EOF'
import json, sys, pathlib
vals = set()
for j in ['raw/all-refs-unredacted.json']:
    for x in json.load(open(j)):
        vals.add(x['Secret'])
txt = ''.join(p.read_text(errors='replace') for p in pathlib.Path(sys.argv[1]).rglob('*') if p.is_file())
hits = [v for v in vals if v in txt]
print(f'exact matched values checked: {len(vals)}; present in payload: {len(hits)}')
print('telegram-shaped strings in payload:', len(__import__("re").findall(r'\d{6,}:[A-Za-z0-9_=-]{20,}', txt)))
print('JWT-shaped strings in payload:', len(__import__("re").findall(r'eyJ[\w-]{8,}\.[\w-]{8,}', txt)))
sys.exit(1 if hits else 0)
EOF
echo "exact-value check exit=$?"
