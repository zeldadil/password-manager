#!/usr/bin/env python3
"""QA independent mutation run for PR #294 (t_7a62a0c5), written by qa (not the implementer's harness).

usage: qa-mutants-294.py <api dir> [MUTANT_ID ...]
Each mutant = list of exact-one-match edits. A mutant whose edit does not apply is INVALID (never run).
Runs every tests/ops-*.test.ts file. KILLED only if a FAIL line names a spec; reports which spec(s),
whether the expected named spec is among them, and flags any 'timed out' failure.
"""
import pathlib, re, subprocess, sys

API = pathlib.Path(sys.argv[1]).resolve()
SPECS = sorted(str(p.relative_to(API)) for p in (API / 'tests').glob('ops-*.test.ts'))
R = 'src/ops/restore.ts'; B = 'src/ops/backup.ts'
VERIFY = "if (reread !== sha256 || recorded !== sha256 || header.toString('latin1') !== AGE_HEADER) {"
COPY = "    const actual = copyArchivePrivately(archivePath, opts.archive, sealed);"
OPEN = "constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);"
OUT = "    const out = openSync(dest, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);"

# (id, expected killer spec-title prefix or None, description, [(file, old, new), ...])
M = [
 ('Q1', 'Q1:', 'backup verify: drop conjunct reread !== sha256',
  [(B, VERIFY, "if (recorded !== sha256 || header.toString('latin1') !== AGE_HEADER) {")]),
 ('Q2', 'Q2:', 'backup verify: drop conjunct recorded !== sha256',
  [(B, VERIFY, "if (reread !== sha256 || header.toString('latin1') !== AGE_HEADER) {")]),
 ('Q3', None, 'backup verify: drop conjunct header (pre-existing R1 spec expected)',
  [(B, VERIFY, "if (reread !== sha256 || recorded !== sha256) {")]),
 ('Q4', 'Q4:', 'restore: O_NONBLOCK removed from archive open',
  [(R, OPEN, "constants.O_RDONLY | constants.O_NOFOLLOW);")]),
 ('Q5', 'Q5:', 'restore: copy, then hash by re-reading the backup-dir path (card wording)',
  [(R, COPY, "    copyArchivePrivately(archivePath, opts.archive, sealed); const actual = await (await import('./backup')).sha256File(archivePath);")]),
 ('Q5d', 'Q5', 'restore: same split inside copyArchivePrivately (hash = readFileSync(source) after the copy)',
  [(R, "  readSync,\n", "  readSync,\n  readFileSync,\n"),
   (R, "      return hash.digest('hex');", "      return createHash('sha256').update(readFileSync(source)).digest('hex');")]),
 ('Q5b', 'Q5', 'restore: hash the backup-dir PATH first, then copy (split read, other order)',
  [(R, COPY, "    const actual = await (await import('./backup')).sha256File(archivePath); copyArchivePrivately(archivePath, opts.archive, sealed);")]),
 ('Q5e', 'Q5', 'restore: hash via a FIRST safe copy (discarded), then decrypt a SECOND copy re-opened from the path (split read, hash-first, FIFO/symlink checks intact)',
  [(R, COPY, "    const probe = `${sealed}.p`; const actual = copyArchivePrivately(archivePath, opts.archive, probe); removeIfExists(probe); copyArchivePrivately(archivePath, opts.archive, sealed);")]),
 ('Q6a', 'Q6:', 'restore: private copy mode 0644 only (O_EXCL kept)',
  [(R, OUT, OUT.replace('0o600', '0o644'))]),
 ('Q6b', 'Q6:', 'restore: O_EXCL dropped only (mode 0600 kept)',
  [(R, OUT, OUT.replace(' | constants.O_EXCL', ''))]),
 ('Q7', None, 'backup: .partial opened w/0644 instead of wx/0600 (optional, near-equivalent)',
  [(B, "    pipeline(child.stdout, tap, createWriteStream(out, { flags: 'wx', mode: 0o600 })),",
    "    pipeline(child.stdout, tap, createWriteStream(out, { flags: 'w', mode: 0o644 })),")]),
]


def run_specs():
    p = subprocess.run(['npx', 'vitest', 'run', *SPECS], cwd=API, capture_output=True, text=True, timeout=900)
    out = re.sub(r'\x1b\[[0-9;]*m', '', p.stdout + p.stderr)
    tl = [l.strip() for l in out.splitlines() if re.match(r'\s*Tests\s+\d', l)]
    fails = sorted({l.strip() for l in out.splitlines() if re.match(r'\s*FAIL\s+tests/', l)})
    timed = len(re.findall(r'timed out', out))
    return p.returncode, (tl[-1] if tl else 'NO Tests LINE'), fails, timed


head = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=API, capture_output=True, text=True).stdout.strip()
print(f'HEAD {head}\nspecs: {" ".join(SPECS)}', flush=True)
only = set(sys.argv[2:])
rc, tl, fails, timed = run_specs()
print(f'CONTROL rc={rc} {tl} timed_out={timed}', flush=True)
assert rc == 0 and 'passed' in tl and 'failed' not in tl, 'control must be green'
for mid, want, desc, edits in M:
    if only and mid not in only:
        continue
    originals = {}
    ok = True
    for f, old, new in edits:
        path = API / f
        src = originals.setdefault(f, path.read_text())
        cur = path.read_text()
        if cur.count(old) != 1:
            ok = False
            print(f'{mid} INVALID edit did not apply (count={cur.count(old)}) {desc}', flush=True)
            break
        path.write_text(cur.replace(old, new))
    try:
        if ok:
            rc, tl, fails, timed = run_specs()
    finally:
        for f, src in originals.items():
            (API / f).write_text(src)
    if not ok:
        continue
    verdict = 'KILLED' if fails else ('SURVIVED' if rc == 0 else f'ERROR(rc={rc}, no FAIL line)')
    named = ''
    if want and fails:
        named = ' named-spec=' + ('YES' if any(f' > {want}' in l for l in fails) else 'NO')
    print(f'{mid} {verdict}{named} timed_out={timed} | {desc} [{tl}]', flush=True)
    for l in fails[:8]:
        print(f'      {l[:200]}', flush=True)
st = subprocess.run(['git', 'status', '--porcelain', '--', 'src'], cwd=API, capture_output=True, text=True).stdout
print('src clean' if st.strip() == '' else f'SRC DIRTY: {st}')
