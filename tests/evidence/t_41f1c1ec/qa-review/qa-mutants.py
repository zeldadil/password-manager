#!/usr/bin/env python3
"""QA reviewer mutants for t_41f1c1ec (PR #288) — behaviours the handoff's 14 unit mutants did not target.
Each mutant: exact-one-match replace, run the 3 ops spec files, restore with git checkout, assert clean tree."""
import subprocess, sys, re, pathlib

API = pathlib.Path('/home/sap/.hermes/profiles/qa/cache/scratch/rv288/repo/apps/services/api')
SPECS = ['tests/ops-archive.unit.test.ts', 'tests/ops-backup-restore.test.ts', 'tests/ops-pre-migration.test.ts']

M = [
 ('R1', 'src/ops/backup.ts',
  "if (reread !== sha256 || recorded !== sha256 || header.toString('latin1') !== AGE_HEADER) {",
  "if (false) {", 'backup: post-write verification removed (retention no longer gated on a verified archive)'),
 ('R2', 'src/ops/backup.ts',
  "    removeIfExists(snapshot);\n    if (partial)",
  "    if (partial)", 'backup: clear snapshot not deleted at the end'),
 ('R3', 'src/ops/sqlite-file.ts',
  "    if (!ok) throw new OpsError(`integrity_check reported",
  "    if (false) throw new OpsError(`integrity_check reported",
  'checkDatabase: integrity_check result ignored (backup + restore + snapshot)'),
 ('R4', 'src/ops/restore.ts',
  "const clear = join(dirname(opts.dbPath), `.pm-restore-",
  "const clear = join(opts.backupDir, `.pm-restore-",
  'restore: clear database decrypted into the BACKUP dir instead of the data volume'),
 ('R5', 'src/ops/archive.ts',
  "if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v) || v.length > 255) {",
  "if (!/^[A-Za-z0-9.][A-Za-z0-9._\\/-]*$/.test(v) || v.length > 255) {",
  'restore: --archive accepts a path (../ traversal out of PM_BACKUP_DIR)'),
 ('R6', 'src/ops/pre-migration.ts',
  "  if (free < needed) {",
  "  if (false) {", 'pre-migration: free-space check removed'),
 ('R7', 'src/ops/pre-migration.ts',
  "    const expired = Number.isNaN(started) || now - started >= SNAPSHOT_MAX_AGE_MS;",
  "    const expired = now - started >= SNAPSHOT_MAX_AGE_MS;", 'pre-migration: unreadable first-start record no longer expires'),
 ('R8', 'src/migrate.ts',
  "if (withSnapshot && existed && state === 'pending') {",
  "if (withSnapshot && existed && state !== 'newer') {", 'migrate: snapshot also taken when schema is up to date'),
 ('R9', 'src/ops/restore.ts',
  "    const movedAside = moveLiveDatabaseAside(opts.dbPath, stamp);",
  "    const movedAside: string[] = []; for (const f of [opts.dbPath, `${opts.dbPath}-journal`, `${opts.dbPath}-wal`, `${opts.dbPath}-shm`]) removeIfExists(f);",
  'restore: live database DELETED instead of moved aside'),
 ('R10', 'src/ops/archive.ts',
  "    const week = isoWeekKey(a.stamp);\n    if (!weeks.has(week) && weeks.size < keepWeekly) {",
  "    const week = isoWeekKey(a.stamp);\n    if (false) {", 'retention: weekly tier ignored'),
 ('R11', 'src/ops/backup.ts',
  "    throw new OpsError(`cannot restrict ${dir} to mode 0700",
  "    return; throw new OpsError(`cannot restrict ${dir} to mode 0700", 'backup: dir not restrictable to 0700 accepted'),
 ('R12', 'src/ops/restore.ts',
  "  if (!st.isFile()) throw",
  "  if (false) throw", 'restore: non-regular archive (symlink) accepted'),
]

def run_specs():
    p = subprocess.run(['npx', 'vitest', 'run', *SPECS], cwd=API, capture_output=True, text=True)
    out = re.sub(r'\x1b\[[0-9;]*m', '', p.stdout + p.stderr)
    tl = [l.strip() for l in out.splitlines() if re.match(r'\s*Tests\s+\d', l)]
    fails = [l.strip() for l in out.splitlines() if re.match(r'\s*(×|FAIL)\s', l)]
    return p.returncode, (tl[-1] if tl else 'NO Tests LINE'), fails

only = set(sys.argv[1:])
rc, tl, _ = run_specs()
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
        rc, tl, fails = run_specs()
    finally:
        subprocess.run(['git', 'checkout', '--', f], cwd=API, check=True)
    verdict = 'KILLED' if rc != 0 else 'SURVIVED'
    print(f'{mid} {verdict:8} {desc}  [{tl}]', flush=True)
    for l in fails[:4]: print(f'      {l[:180]}', flush=True)
st = subprocess.run(['git', 'status', '--porcelain', '--', 'src'], cwd=API, capture_output=True, text=True).stdout
print('src clean' if st.strip() == '' else f'SRC DIRTY: {st}')
