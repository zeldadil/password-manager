#!/usr/bin/env python3
"""Combined mutants for the single-mutant survivors of mutate.py (M04, M05,
M20, M20b, M23): check that each survivor is equivalent only because another
layer still enforces the behaviour, and that the tests pin the behaviour once
both layers are removed. Run from apps/services/api."""
import importlib.util, re, subprocess, pathlib, hashlib, sys

spec = importlib.util.spec_from_file_location('m', str(pathlib.Path(__file__).with_name('mutate.py')))
src = pathlib.Path(__file__).with_name('mutate.py').read_text()
# Extract the M list without running the loop.
ns = {}
exec(src.split('only = set(')[0], ns)
MUT = {m[0].split()[0]: m for m in ns['M']}

COMBOS = [
    ('C1 M03+M04 (no round-trip, padding optional)', ['M03', 'M04']),
    ('C2 M03+M05 (no round-trip, url-safe alphabet)', ['M03', 'M05']),
    ('C3 M20+M20b (schema open AND reply adds verifierHash)', ['M20', 'M20b']),
    ('C4 M23 + username UNIQUE dropped is not testable here (DB constraint) - M21+M23', ['M21', 'M23']),
]
API = pathlib.Path.cwd()
for name, ids in COMBOS:
    saved = {}
    ok = True
    for i in ids:
        _, f, old, new = MUT[i]
        p = API / f
        if f not in saved:
            saved[f] = p.read_bytes()
        t = p.read_text()
        if t.count(old) != 1:
            print(f'{name}: SKIP ({i} match count {t.count(old)})'); ok = False; break
        p.write_text(t.replace(old, new))
    try:
        if ok:
            r = subprocess.run(['npx', 'vitest', 'run', 'tests/auth/register.test.ts', 'tests/auth/register-body.unit.test.ts'],
                               capture_output=True, text=True, timeout=300)
            out = re.sub(r'\x1b\[[0-9;]*m', '', r.stdout + r.stderr)
            fails = sorted(set(re.findall(r'(?:FAIL|×)\s+(.+?)(?:\s+\d+ms)?$', out, re.M)))
            summ = re.findall(r'Tests\s+(.+)', out)
            print(f'{name}: {"KILLED" if r.returncode else "SURVIVED"} rc={r.returncode} {summ[-1] if summ else ""}{" TIMEOUT-SEEN" if "timed out" in out else ""}')
            for fl in fails[:4]:
                print(f'    - {fl[:150]}')
    finally:
        for f, b in saved.items():
            (API / f).write_bytes(b)
print('git status src after restore:', repr(subprocess.run(['git', 'status', '--porcelain', '--', 'src'], capture_output=True, text=True).stdout))
