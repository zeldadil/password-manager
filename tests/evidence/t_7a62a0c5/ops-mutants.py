#!/usr/bin/env python3
"""t_7a62a0c5 — mutation run for the ADR-015 ops code (follow-up of QA round 2 on PR #288).

Mutant list = QA's qa-mutants.py (branch qa/evidence-pr288-review,
tests/evidence/t_41f1c1ec/qa-review-round2/), same anchors, same replacements.
Differences: every apps/services/api/tests/ops-*.test.ts spec file is run (the
new ops-backup-restore-pins file included), and the API dir is an argument so
the same script runs on a master worktree (baseline) and on the branch.

usage: ops-mutants.py <api dir> [MUTANT_ID ...]
Each mutant: exact-one-match replace, run the ops specs, restore the original
text, and check `git status` of src at the end.
"""
import pathlib, re, subprocess, sys

API = pathlib.Path(sys.argv[1]).resolve()
SPECS = sorted(str(p.relative_to(API)) for p in (API / 'tests').glob('ops-*.test.ts'))
R = 'src/ops/restore.ts'; B = 'src/ops/backup.ts'; S = 'src/ops/sqlite-file.ts'
VERIFY = "if (reread !== sha256 || recorded !== sha256 || header.toString('latin1') !== AGE_HEADER) {"

M = [
 ('B1a', R, "    await ageDecrypt(ageBin, sealed, clear);", "    await ageDecrypt(ageBin, archivePath, clear);",
  'restore decrypts the backup-dir path again (the round-1 defect)'),
 ('B1b', R, "  const sealed = join(dataDir, `.pm-restore-", "  const sealed = join(opts.backupDir, `.pm-restore-",
  'private copy placed in the BACKUP dir (attacker-writable)'),
 ('R4', R, "  const clear = join(dataDir, `.pm-restore-", "  const clear = join(opts.backupDir, `.pm-restore-",
  'clear DB decrypted into the backup dir'),
 ('R12a', R, "    if (!fstatSync(fd).isFile()) throw", "    if (false) throw", 'fstat regular-file check removed'),
 ('R12b', R, "constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);",
  "constants.O_RDONLY | constants.O_NONBLOCK);", 'O_NOFOLLOW removed (symlink followed)'),
 ('K1', R, "  } finally {\n    removeIfExists(sealed);\n    removeIfExists(clear);",
  "  } finally {\n    removeIfExists(clear);", 'sealed copy left on the volume on failure (finally)'),
 ('K1b', R, "    await ageDecrypt(ageBin, sealed, clear);\n    removeIfExists(sealed);",
  "    await ageDecrypt(ageBin, sealed, clear);", 'sealed copy not removed right after decrypt (success path: finally still removes)'),
 ('R1', B, VERIFY, "if (false) {", 'backup post-write verification removed entirely'),
 ('R3', S, "    if (!ok) throw new OpsError(`integrity_check reported", "    if (false) throw new OpsError(`integrity_check reported",
  'checkDatabase ignores integrity_check'),
 ('R11', B, "    throw new OpsError(`cannot restrict ${dir} to mode 0700",
  "    return; throw new OpsError(`cannot restrict ${dir} to mode 0700", 'backup dir not restrictable to 0700 accepted'),
 ('Q1', B, VERIFY, "if (recorded !== sha256 || header.toString('latin1') !== AGE_HEADER) {",
  'backup verify: conjunct "on-disk bytes == hash of age output" dropped'),
 ('Q2', B, VERIFY, "if (reread !== sha256 || header.toString('latin1') !== AGE_HEADER) {",
  'backup verify: conjunct ".sha256 file == hash" dropped'),
 ('Q3', B, VERIFY, "if (reread !== sha256 || recorded !== sha256) {", 'backup verify: conjunct "age header" dropped'),
 ('Q4', R, "constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);",
  "constants.O_RDONLY | constants.O_NOFOLLOW);", 'O_NONBLOCK removed (a FIFO would block the restore)'),
 ('Q5', R, "    const actual = copyArchivePrivately(archivePath, opts.archive, sealed);",
  "    copyArchivePrivately(archivePath, opts.archive, sealed); const actual = await (await import('./backup')).sha256File(archivePath);",
  'copy taken, but the hash re-reads the backup-dir PATH (split copy/hash: B1 class)'),
 ('Q6', R, "    const out = openSync(dest, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);",
  "    const out = openSync(dest, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, 0o644);",
  'private copy created 0644 / non-exclusive'),
 ('Q7', B, "    pipeline(child.stdout, tap, createWriteStream(out, { flags: 'wx', mode: 0o600 })),",
  "    pipeline(child.stdout, tap, createWriteStream(out, { flags: 'w', mode: 0o644 })),",
  'backup .partial created 0644, non-exclusive (chmodSync after still sets 0600)'),
]


def run_specs():
    p = subprocess.run(['npx', 'vitest', 'run', *SPECS], cwd=API, capture_output=True, text=True, timeout=900)
    out = re.sub(r'\x1b\[[0-9;]*m', '', p.stdout + p.stderr)
    tl = [l.strip() for l in out.splitlines() if re.match(r'\s*Tests\s+\d', l)]
    fails = sorted({l.strip() for l in out.splitlines() if re.match(r'\s*FAIL\s+tests/', l)})
    return p.returncode, (tl[-1] if tl else 'NO Tests LINE'), fails


head = subprocess.run(['git', 'rev-parse', '--short', 'HEAD'], cwd=API, capture_output=True, text=True).stdout.strip()
print(f'HEAD {head}  specs: {" ".join(SPECS)}', flush=True)
only = set(sys.argv[2:])
rc, tl, _ = run_specs()
print(f'CONTROL rc={rc} {tl}', flush=True)
assert rc == 0 and 'passed' in tl, 'control must be green'
for mid, f, old, new, desc in M:
    if only and mid not in only:
        continue
    path = API / f
    src = path.read_text()
    n = src.count(old)
    if n != 1:
        print(f'{mid} INVALID anchor (count={n})  {desc}', flush=True)
        continue
    path.write_text(src.replace(old, new))
    try:
        rc, tl, fails = run_specs()
    finally:
        path.write_text(src)
    verdict = 'KILLED' if rc != 0 else 'SURVIVED'
    print(f'{mid} {verdict:8} {desc}  [{tl}]', flush=True)
    for l in fails[:6]:
        print(f'      {l[:220]}', flush=True)
st = subprocess.run(['git', 'status', '--porcelain', '--', 'src'], cwd=API, capture_output=True, text=True).stdout
print('src clean' if st.strip() == '' else f'SRC DIRTY: {st}')
