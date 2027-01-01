#!/usr/bin/env python3
"""QA round-2 mutants for t_41f1c1ec (PR #288 head 0320da5 merged onto master b706b2e).
Re-runs the implementer's round-2 mutants independently plus reviewer mutants on conjuncts / alternatives
the handoff did not target. Each: exact-one-match replace, run the 3 ops spec files, git checkout, clean-tree check."""
import subprocess, sys, re, pathlib

API = pathlib.Path('/home/sap/.hermes/profiles/qa/cache/scratch/rv288r2/repo/apps/services/api')
SPECS = ['tests/ops-archive.unit.test.ts', 'tests/ops-backup-restore.test.ts', 'tests/ops-pre-migration.test.ts']
R = 'src/ops/restore.ts'; B = 'src/ops/backup.ts'; S = 'src/ops/sqlite-file.ts'

M = [
 # --- the implementer's round-2 mutants, re-derived by the reviewer ---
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
 ('R1', B, "if (reread !== sha256 || recorded !== sha256 || header.toString('latin1') !== AGE_HEADER) {", "if (false) {",
  'backup post-write verification removed entirely'),
 ('R3', S, "    if (!ok) throw new OpsError(`integrity_check reported", "    if (false) throw new OpsError(`integrity_check reported",
  'checkDatabase ignores integrity_check'),
 ('R11', B, "    throw new OpsError(`cannot restrict ${dir} to mode 0700",
  "    return; throw new OpsError(`cannot restrict ${dir} to mode 0700", 'backup dir not restrictable to 0700 accepted'),
 # --- reviewer-only mutants (conjuncts, nearest alternatives) ---
 ('Q1', B, "if (reread !== sha256 || recorded !== sha256 || header.toString('latin1') !== AGE_HEADER) {",
  "if (recorded !== sha256 || header.toString('latin1') !== AGE_HEADER) {",
  'backup verify: conjunct "on-disk bytes == hash of age output" dropped'),
 ('Q2', B, "if (reread !== sha256 || recorded !== sha256 || header.toString('latin1') !== AGE_HEADER) {",
  "if (reread !== sha256 || header.toString('latin1') !== AGE_HEADER) {",
  'backup verify: conjunct ".sha256 file == hash" dropped'),
 ('Q3', B, "if (reread !== sha256 || recorded !== sha256 || header.toString('latin1') !== AGE_HEADER) {",
  "if (reread !== sha256 || recorded !== sha256) {",
  'backup verify: conjunct "age header" dropped'),
 ('Q4', R, "constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);",
  "constants.O_RDONLY | constants.O_NOFOLLOW);", 'O_NONBLOCK removed (a FIFO would block the restore)'),
 ('Q5', R, "    const actual = copyArchivePrivately(archivePath, opts.archive, sealed);",
  "    copyArchivePrivately(archivePath, opts.archive, sealed); const actual = await (await import('./backup')).sha256File(archivePath);",
  'copy taken, but the hash re-reads the backup-dir PATH (split copy/hash: same B1 class, different swap timing)'),
 ('Q6', R, "    const out = openSync(dest, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);",
  "    const out = openSync(dest, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, 0o644);",
  'private copy created 0644 / non-exclusive'),
 ('Q7', B, "    pipeline(child.stdout, tap, createWriteStream(out, { flags: 'wx', mode: 0o600 })),",
  "    pipeline(child.stdout, tap, createWriteStream(out, { flags: 'w', mode: 0o644 })),",
  'backup .partial created 0644, non-exclusive (chmodSync after still sets 0600)'),
]

def run_specs():
    p = subprocess.run(['npx', 'vitest', 'run', *SPECS], cwd=API, capture_output=True, text=True, timeout=600)
    out = re.sub(r'\x1b\[[0-9;]*m', '', p.stdout + p.stderr)
    tl = [l.strip() for l in out.splitlines() if re.match(r'\s*Tests\s+\d', l)]
    fails = [l.strip() for l in out.splitlines() if re.match(r'\s*(×|FAIL)\s', l)]
    tmo = 'timed out' in out
    return p.returncode, (tl[-1] if tl else 'NO Tests LINE'), fails, tmo

only = set(sys.argv[1:])
rc, tl, _, _ = run_specs()
print(f'CONTROL rc={rc} {tl}', flush=True)
assert rc == 0 and 'passed' in tl
for mid, f, old, new, desc in M:
    if only and mid not in only: continue
    path = API / f
    src = path.read_text()
    n = src.count(old)
    if n != 1:
        print(f'{mid} INVALID anchor (count={n})  {desc}', flush=True); continue
    path.write_text(src.replace(old, new))
    try:
        rc, tl, fails, tmo = run_specs()
    finally:
        subprocess.run(['git', 'checkout', '--', f], cwd=API, check=True)
    verdict = 'KILLED' if rc != 0 else 'SURVIVED'
    print(f'{mid} {verdict:8} {desc}  [{tl}]{"  (timeout seen)" if tmo else ""}', flush=True)
    for l in fails[:5]: print(f'      {l[:200]}', flush=True)
st = subprocess.run(['git', 'status', '--porcelain', '--', 'src'], cwd=API, capture_output=True, text=True).stdout
print('src clean' if st.strip() == '' else f'SRC DIRTY: {st}')
