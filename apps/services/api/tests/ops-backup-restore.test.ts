/**
 * ADR-015 backup / restore / pre-migration snapshot on real SQLite files
 * (t_41f1c1ec).
 *
 * The real `age` is exercised by the Docker drill
 * (deploy/smoke/backup-restore-drill.sh, CI job docker-images). Here the CLI
 * (src/ops/backup-cli.ts) runs as a child process with a FAKE `age` first on
 * PATH: it prepends the age v1 header on --encrypt, and on --decrypt accepts
 * only the identity line FAKE_ID_OK on stdin. That pins the command's own
 * steps — checks, order, file modes, retention after verification, refusals,
 * session purge, move-aside — without any cryptography. Two environment hooks
 * of the fake age (attacker swap of the archive at decrypt time, and a spy of
 * the decrypt input and directory listings) pin that the bytes decrypted are
 * the bytes hashed (QA review round 1, B1). Synthetic data only
 * (AR-4).
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from '../src/schema';
import { openTestSqlite } from './helpers/test-sqlite';
import { checkDatabase, purgeSessions, snapshotDatabase, OpsError } from '../src/ops/sqlite-file';
import { moveLiveDatabaseAside } from '../src/ops/restore';
import { AGE_HEADER } from '../src/ops/backup';
import { journalSchemaTag } from '../src/ops/schema-version';

const API_DIR = join(import.meta.dirname, '..');
const MIGRATIONS = join(API_DIR, 'migrations');
const BUILD_TAG = journalSchemaTag(MIGRATIONS);
const FAKE_RECIPIENT = `age1${'q'.repeat(58)}`;
/** Test double: age exits 1 (malformed recipient) after reading its input. */
const FAILING_RECIPIENT = `age1${'z'.repeat(58)}`;
/** Test double: age exits 0 but writes output WITHOUT the age header (post-write verification must catch it). */
const HEADERLESS_RECIPIENT = `age1${'y'.repeat(58)}`;
const FAKE_ID_OK = 'FAKE_ID_OK';

const tmp = mkdtempSync(join(tmpdir(), 'pm-t41f1c1ec-'));
const fakeBin = join(tmp, 'bin');
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

beforeAll(() => {
  mkdirSync(fakeBin);
  writeFileSync(
    join(fakeBin, 'age'),
    [
      '#!/bin/sh',
      '# Test double of age (see file header). No cryptography.',
      '# --encrypt: output on stdout (or -o FILE).',
      '# --decrypt -i - FILE: optional hooks for the specs, set in the environment:',
      '#   FAKE_AGE_SWAP_FROM/FAKE_AGE_SWAP_TO  attacker: rename FROM over TO before reading FILE',
      '#   FAKE_AGE_SPY                          append the input path and both directory listings',
      'mode=$1; shift',
      'if [ "$mode" = --encrypt ]; then',
      '  out="" hdr=1',
      `  while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift 2;; -r) [ "$2" = "${FAILING_RECIPIENT}" ] && { cat >/dev/null; echo "age: error: malformed recipient" >&2; exit 1; }; [ "$2" = "${HEADERLESS_RECIPIENT}" ] && hdr=0; shift 2;; *) shift;; esac; done`,
      '  [ -n "$out" ] && exec > "$out"',
      `  [ "$hdr" = 1 ] && echo "${AGE_HEADER.trimEnd()}"`,
      '  cat',
      'elif [ "$mode" = --decrypt ]; then',
      '  [ -n "$FAKE_AGE_SWAP_FROM" ] && mv -f "$FAKE_AGE_SWAP_FROM" "$FAKE_AGE_SWAP_TO"',
      '  id=$(cat)',
      '  if [ "$id" != "FAKE_ID_OK" ]; then echo "age: error: no identity matched any of the recipients" >&2; exit 1; fi',
      '  tail -c +23 "$3"',
      '  if [ -n "$FAKE_AGE_SPY" ]; then',
      '    exec >/dev/null; sleep 0.5',
      '    { echo "input=$3"; echo "backups:"; ls -A "$PM_BACKUP_TARGET"; echo "data:"; ls -A "$(dirname "$DATABASE_URL")"; } >> "$FAKE_AGE_SPY"',
      '  fi',
      'else',
      '  exit 64',
      'fi',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
});

let seq = 0;
function freshDir(label: string): { data: string; backups: string; db: string } {
  const root = join(tmp, `${label}-${++seq}`);
  const data = join(root, 'data');
  const backups = join(root, 'backups');
  mkdirSync(data, { recursive: true, mode: 0o700 });
  mkdirSync(backups, { recursive: true, mode: 0o755 });
  return { data, backups, db: join(data, 'pm.db') };
}

/** A migrated database with one synthetic user, one session, one refresh token. */
function seedDatabase(path: string): { email: string } {
  const sql = openTestSqlite(path);
  try {
    migrate(drizzle(sql, { schema }), { migrationsFolder: MIGRATIONS });
    const userId = randomUUID();
    const email = `ops-${randomBytes(4).toString('hex')}@example.test`;
    const now = Date.now();
    sql
      .prepare(
        `INSERT INTO users (id, email, username, salt, kdf_params, vault_key_encrypted, vault_key_iv, vault_key_tag,
           verifier_secret, server_salt, verifier_hash, created_at, updated_at)
         VALUES (?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(userId, email, email.split('@')[0], randomBytes(16), randomBytes(32), randomBytes(12), randomBytes(16),
        randomBytes(32), randomBytes(32), randomBytes(32), now, now);
    sql
      .prepare('INSERT INTO sessions (id, user_id, refresh_token_hash, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(randomUUID(), userId, randomBytes(32).toString('hex'), now + 3_600_000, now, now);
    sql
      .prepare('INSERT INTO refresh_tokens (id, user_id, token_hash, issued_at, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(randomUUID(), userId, randomBytes(32).toString('hex'), now, now + 3_600_000, now, now);
    return { email };
  } finally {
    sql.close();
  }
}

/**
 * A database that opens and passes foreign_key_check but FAILS
 * integrity_check — and keeps failing it through VACUUM INTO (which copies
 * rows without re-checking constraints), so the backup's check on the
 * snapshot really sees it: a NOT NULL constraint added to the schema text
 * after a NULL row was stored. Needs better-sqlite3's unsafe mode (the
 * defensive flag forbids writing sqlite_master).
 */
function corruptIntegrity(path: string): void {
  const sql = openTestSqlite(path);
  try {
    sql.exec("CREATE TABLE ops_probe (id INTEGER PRIMARY KEY, v TEXT); INSERT INTO ops_probe (v) VALUES (NULL);");
    sql.unsafeMode(true);
    sql.pragma('writable_schema = ON');
    sql
      .prepare("UPDATE sqlite_master SET sql = 'CREATE TABLE ops_probe (id INTEGER PRIMARY KEY, v TEXT NOT NULL)' WHERE name = 'ops_probe'")
      .run();
  } finally {
    sql.close();
  }
}

function count(path: string, table: string): number {
  const sql = openTestSqlite(path);
  try {
    return (sql.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
  } finally {
    sql.close();
  }
}

function runCli(
  args: string[],
  env: Record<string, string>,
  input = '',
): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/ops/backup-cli.ts', ...args], {
    cwd: API_DIR,
    input,
    encoding: 'utf8',
    env: { PATH: `${fakeBin}:${process.env.PATH}`, HOME: tmp, ...env },
    timeout: 60_000,
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);
const shaOf = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

describe('sqlite-file: snapshot, checks, session purge', () => {
  it('VACUUM INTO snapshot: same content, mode 0600, refuses an existing target', () => {
    const d = freshDir('snap');
    const { email } = seedDatabase(d.db);
    const snap = join(d.data, 'copy.db');
    snapshotDatabase(d.db, snap);
    expect(mode(snap)).toBe('600');
    expect(checkDatabase(snap).schemaTag).toBe(BUILD_TAG);
    expect(readFileSync(snap).includes(Buffer.from(email))).toBe(true);
    expect(() => snapshotDatabase(d.db, snap)).toThrow(OpsError);
  });

  it('checkDatabase refuses a file that is not SQLite and a foreign-key violation', () => {
    const d = freshDir('check');
    writeFileSync(join(d.data, 'junk.db'), randomBytes(4096));
    expect(() => checkDatabase(join(d.data, 'junk.db'))).toThrow(OpsError);

    seedDatabase(d.db);
    const sql = openTestSqlite(d.db);
    sql.exec('PRAGMA foreign_keys = OFF;');
    const now = Date.now();
    sql
      .prepare('INSERT INTO sessions (id, user_id, refresh_token_hash, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(randomUUID(), randomUUID(), 'x', now, now, now);
    sql.close();
    expect(() => checkDatabase(d.db)).toThrow(/foreign_key_check reported 1 violation/);
  });

  it('purgeSessions deletes every session and refresh token, nothing else', () => {
    const d = freshDir('purge');
    seedDatabase(d.db);
    expect(purgeSessions(d.db)).toEqual({ sessions: 1, refreshTokens: 1 });
    expect(count(d.db, 'sessions')).toBe(0);
    expect(count(d.db, 'refresh_tokens')).toBe(0);
    expect(count(d.db, 'users')).toBe(1);
  });

  it('moveLiveDatabaseAside moves pm.db and its side files together, 0600', () => {
    const d = freshDir('aside');
    for (const s of ['', '-journal', '-wal', '-shm']) writeFileSync(`${d.db}${s}`, 'x', { mode: 0o644 });
    const moved = moveLiveDatabaseAside(d.db, '20270101T000000Z');
    expect(moved.map((p) => p.split('/').pop()).sort()).toEqual([
      'pm.db-journal.before-restore-20270101T000000Z',
      'pm.db-shm.before-restore-20270101T000000Z',
      'pm.db-wal.before-restore-20270101T000000Z',
      'pm.db.before-restore-20270101T000000Z',
    ]);
    for (const p of moved) expect(mode(p)).toBe('600');
    expect(existsSync(d.db)).toBe(false);
  });
});

describe('backup command (fake age)', () => {
  it('writes archive + .sha256 (0600) in a 0700 dir, no clear copy anywhere, prints the SHA-256', () => {
    const d = freshDir('backup');
    const { email } = seedDatabase(d.db);
    const r = runCli(['backup'], { DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups, PM_BACKUP_RECIPIENT: FAKE_RECIPIENT });
    expect(r.status, r.out).toBe(0);
    const archives = readdirSync(d.backups).filter((n) => n.endsWith('.db.age'));
    expect(archives).toHaveLength(1);
    const name = archives[0]!;
    expect(name).toMatch(new RegExp(`^pm-backup-\\d{8}T\\d{6}Z-${BUILD_TAG}\\.db\\.age$`));
    const archive = join(d.backups, name);
    const sha = shaOf(archive);
    expect(r.out).toContain(`[backup] SHA-256: ${sha}`);
    expect(readFileSync(`${archive}.sha256`, 'utf8')).toBe(`${sha}  ${name}\n`);
    expect(mode(d.backups)).toBe('700');
    expect(mode(archive)).toBe('600');
    expect(mode(`${archive}.sha256`)).toBe('600');
    expect(readdirSync(d.backups).sort()).toEqual([name, `${name}.sha256`]);
    expect(readdirSync(d.data)).toEqual(['pm.db']); // snapshot removed
    // The fake "encryption" is gzip under an age header: the content is the database.
    expect(readFileSync(archive).subarray(0, AGE_HEADER.length).toString()).toBe(AGE_HEADER);
    expect(readFileSync(archive).includes(Buffer.from(email))).toBe(false); // compressed, never raw
  });

  it('refuses without a recipient, with a missing database, and with a backup dir it cannot own', () => {
    const d = freshDir('refuse');
    let r = runCli(['backup'], { DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups, PM_BACKUP_RECIPIENT: '' });
    expect(r.status).toBe(1);
    expect(r.out).toContain('PM_BACKUP_RECIPIENT is not set');
    r = runCli(['backup'], { DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups, PM_BACKUP_RECIPIENT: FAKE_RECIPIENT });
    expect(r.status).toBe(1);
    expect(r.out).toContain('nothing to back up');
    seedDatabase(d.db);
    r = runCli(['backup'], { DATABASE_URL: d.db, PM_BACKUP_TARGET: join(d.backups, 'missing'), PM_BACKUP_RECIPIENT: FAKE_RECIPIENT });
    expect(r.status).toBe(1);
    expect(r.out).toContain('does not exist');
    expect(readdirSync(d.data)).toEqual(['pm.db']);
  });

  it('a corrupted database gives no archive and exit 1', () => {
    const d = freshDir('corrupt');
    seedDatabase(d.db);
    const sql = openTestSqlite(d.db);
    sql.exec('PRAGMA foreign_keys = OFF;');
    sql
      .prepare('INSERT INTO refresh_tokens (id, user_id, token_hash, issued_at, expires_at, created_at, updated_at) VALUES (?, ?, ?, 1, 1, 1, 1)')
      .run(randomUUID(), randomUUID(), 'orphan');
    sql.close();
    const r = runCli(['backup'], { DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups, PM_BACKUP_RECIPIENT: FAKE_RECIPIENT });
    expect(r.status).toBe(1);
    expect(r.out).toContain('foreign_key_check');
    expect(readdirSync(d.backups)).toEqual([]);
    expect(readdirSync(d.data)).toEqual(['pm.db']);
  });

  it('the daily backup deletes an expired pre-migration snapshot (§8), and keeps a fresh one', () => {
    const d = freshDir('expiry');
    seedDatabase(d.db);
    const env = { DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups, PM_BACKUP_RECIPIENT: FAKE_RECIPIENT };
    writeFileSync(`${d.db}.pre-migration-7`, 'snapshot', { mode: 0o600 });
    writeFileSync(`${d.db}.pre-migration-7.first-start`, new Date(Date.now() - 6 * 86_400_000).toISOString(), { mode: 0o600 });
    let r = runCli(['backup'], env);
    expect(r.status, r.out).toBe(0);
    expect(readdirSync(d.data).sort()).toEqual(['pm.db', 'pm.db.pre-migration-7', 'pm.db.pre-migration-7.first-start']);
    writeFileSync(`${d.db}.pre-migration-7.first-start`, new Date(Date.now() - 8 * 86_400_000).toISOString());
    rmSync(d.backups, { recursive: true });
    mkdirSync(d.backups);
    r = runCli(['backup'], env);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain('pre-migration snapshot pm.db.pre-migration-7 expired');
    expect(readdirSync(d.data)).toEqual(['pm.db']);
  });

  it('retention runs after a verified archive; a failed backup prunes nothing', () => {
    const d = freshDir('retention');
    seedDatabase(d.db);
    const old = ['pm-backup-20200101T000000Z-1.db.age', 'pm-backup-20200102T000000Z-1.db.age'];
    for (const n of old) {
      writeFileSync(join(d.backups, n), 'old', { mode: 0o600 });
      writeFileSync(join(d.backups, `${n}.sha256`), 'old', { mode: 0o600 });
    }
    writeFileSync(join(d.backups, 'operator-notes.txt'), 'kept');
    const env = { DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups, PM_BACKUP_KEEP_DAILY: '2', PM_BACKUP_KEEP_WEEKLY: '0' };

    // age itself fails after the snapshot was taken (test double: this recipient).
    const failed = runCli(['backup'], { ...env, PM_BACKUP_RECIPIENT: FAILING_RECIPIENT });
    expect(failed.status).toBe(1);
    expect(failed.out).toContain('age encryption failed');
    expect(readdirSync(d.backups).length).toBe(5);
    expect(readdirSync(d.data)).toEqual(['pm.db']);

    const ok = runCli(['backup'], { ...env, PM_BACKUP_RECIPIENT: FAKE_RECIPIENT });
    expect(ok.status, ok.out).toBe(0);
    const names = readdirSync(d.backups).sort();
    expect(names).not.toContain(old[0]);
    expect(names).not.toContain(`${old[0]}.sha256`);
    expect(names).toContain(old[1]);
    expect(names).toContain('operator-notes.txt');
    expect(ok.out).toContain(`retention: deleted ${old[0]}`);
  });

  it('R1: an archive that fails the post-write verification: exit 1, archive kept, NOTHING pruned (§4)', () => {
    const d = freshDir('verify');
    seedDatabase(d.db);
    const old = ['pm-backup-20200101T000000Z-1.db.age', 'pm-backup-20200102T000000Z-1.db.age'];
    for (const n of old) {
      writeFileSync(join(d.backups, n), 'old', { mode: 0o600 });
      writeFileSync(join(d.backups, `${n}.sha256`), 'old', { mode: 0o600 });
    }
    // age "succeeds" (exit 0) but what it wrote is not an age file.
    const r = runCli(['backup'], {
      DATABASE_URL: d.db,
      PM_BACKUP_TARGET: d.backups,
      PM_BACKUP_RECIPIENT: HEADERLESS_RECIPIENT,
      PM_BACKUP_KEEP_DAILY: '1',
      PM_BACKUP_KEEP_WEEKLY: '0',
    });
    expect(r.status, r.out).toBe(1);
    expect(r.out).toMatch(/verification of pm-backup-\S+ failed after writing: archive kept, nothing pruned/);
    expect(r.out).not.toContain('retention: deleted');
    expect(r.out).not.toContain('[backup] SHA-256:');
    const names = readdirSync(d.backups);
    for (const n of old) {
      expect(names).toContain(n);
      expect(names).toContain(`${n}.sha256`);
    }
    expect(names.filter((n) => n.endsWith('.db.age'))).toHaveLength(3); // the new one is kept for inspection
    expect(readdirSync(d.data)).toEqual(['pm.db']);
  });

  it('R3: a database that opens but fails integrity_check gives no archive and exit 1', () => {
    const d = freshDir('integrity');
    seedDatabase(d.db);
    corruptIntegrity(d.db);
    expect(() => checkDatabase(d.db)).toThrow(/integrity_check reported 1 problem/);
    const r = runCli(['backup'], { DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups, PM_BACKUP_RECIPIENT: FAKE_RECIPIENT });
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain('integrity_check reported 1 problem');
    expect(readdirSync(d.backups)).toEqual([]);
    expect(readdirSync(d.data)).toEqual(['pm.db']);
  });
});

describe('backup directory (R11)', () => {
  it('refuses a backup directory it cannot restrict to 0700', async () => {
    vi.resetModules();
    vi.doMock('node:fs', async (orig) => {
      const actual = await orig<typeof import('node:fs')>();
      const chmodSync = (p: import('node:fs').PathLike, m: import('node:fs').Mode) => {
        if (String(p).endsWith('not-ours')) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
        return actual.chmodSync(p, m);
      };
      return { ...actual, chmodSync, default: { ...actual, chmodSync } };
    });
    try {
      const { assertPrivateDir } = await import('../src/ops/backup');
      const d = freshDir('r11');
      const notOurs = join(d.backups, 'not-ours');
      mkdirSync(notOurs, { mode: 0o755 });
      expect(() => assertPrivateDir(notOurs)).toThrow(/cannot restrict .*not-ours to mode 0700/);
      expect(mode(notOurs)).toBe('755');
      assertPrivateDir(d.backups);
      expect(mode(d.backups)).toBe('700');
    } finally {
      vi.doUnmock('node:fs');
      vi.resetModules();
    }
  });
});

describe('restore command (fake age)', () => {
  function backupOf(d: ReturnType<typeof freshDir>): { name: string; sha: string } {
    const r = runCli(['backup'], { DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups, PM_BACKUP_RECIPIENT: FAKE_RECIPIENT });
    expect(r.status, r.out).toBe(0);
    const name = readdirSync(d.backups).find((n) => n.endsWith('.db.age'))!;
    return { name, sha: shaOf(join(d.backups, name)) };
  }

  it('full restore into an empty data dir: checks pass, sessions purged, 0600, notice printed', () => {
    const d = freshDir('restore');
    const { email } = seedDatabase(d.db);
    const { name, sha } = backupOf(d);
    rmSync(d.db);
    const r = runCli(['restore', '--archive', name, '--expect-sha256', sha.toUpperCase()], {
      DATABASE_URL: d.db,
      PM_BACKUP_TARGET: d.backups,
    }, `${FAKE_ID_OK}\n`);
    expect(r.status, r.out).toBe(0);
    for (const step of ['1/7', '2/7', '3/7', '4/7', '5/7', '6/7', '7/7']) expect(r.out).toContain(`[restore] ${step}`);
    expect(r.out).toContain('MASTER PASSWORD CHANGES');
    expect(readdirSync(d.data)).toEqual(['pm.db']);
    expect(mode(d.db)).toBe('600');
    expect(count(d.db, 'users')).toBe(1);
    expect(readFileSync(d.db).includes(Buffer.from(email))).toBe(true);
    expect(count(d.db, 'sessions')).toBe(0);
    expect(count(d.db, 'refresh_tokens')).toBe(0);
  });

  it('moves the live database and its side files aside, never deletes them', () => {
    const d = freshDir('aside-cli');
    seedDatabase(d.db);
    const { name, sha } = backupOf(d);
    writeFileSync(`${d.db}-journal`, 'hot journal', { mode: 0o600 });
    const r = runCli(['restore', '--archive', name, '--expect-sha256', sha], { DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups }, FAKE_ID_OK);
    expect(r.status, r.out).toBe(0);
    const names = readdirSync(d.data).sort();
    expect(names).toHaveLength(3);
    expect(names[0]).toBe('pm.db');
    expect(names[1]).toMatch(/^pm\.db-journal\.before-restore-\d{8}T\d{6}Z$/);
    expect(names[2]).toMatch(/^pm\.db\.before-restore-\d{8}T\d{6}Z$/);
    for (const n of names) expect(mode(join(d.data, n))).toBe('600');
  });

  it('refusals leave the data directory untouched', () => {
    const d = freshDir('refusals');
    seedDatabase(d.db);
    const { name, sha } = backupOf(d);
    const before = readFileSync(d.db);
    const env = { DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups };
    const cases: Array<{ args: string[]; input: string; expect: RegExp; status?: number }> = [
      // wrong recorded SHA-256
      { args: ['--archive', name, '--expect-sha256', '0'.repeat(64)], input: FAKE_ID_OK, expect: /SHA-256 mismatch/ },
      // wrong identity
      { args: ['--archive', name, '--expect-sha256', sha], input: 'FAKE_ID_WRONG', expect: /age could not decrypt/ },
      // path instead of a name
      { args: ['--archive', `../data/pm.db`, '--expect-sha256', sha], input: FAKE_ID_OK, expect: /file name of an archive/, status: 2 },
      // missing archive
      { args: ['--archive', 'absent.db.age', '--expect-sha256', sha], input: FAKE_ID_OK, expect: /not found/ },
      // unknown option
      { args: ['--archive', name, '--expect-sha256', sha, '--force', 'yes'], input: FAKE_ID_OK, expect: /unknown option --force/, status: 2 },
    ];
    for (const c of cases) {
      const r = runCli(['restore', ...c.args], env, c.input);
      expect(r.status, r.out).toBe(c.status ?? 1);
      expect(r.out).toMatch(c.expect);
      expect(readdirSync(d.data)).toEqual(['pm.db']);
      expect(readFileSync(d.db).equals(before)).toBe(true);
    }
  });

  it('refuses an archive altered after the SHA-256 was recorded', () => {
    const d = freshDir('tamper');
    seedDatabase(d.db);
    const { name, sha } = backupOf(d);
    const p = join(d.backups, name);
    const buf = readFileSync(p);
    buf[Math.floor(buf.length / 2)] ^= 0x01;
    chmodSync(p, 0o600);
    writeFileSync(p, buf);
    const r = runCli(['restore', '--archive', name, '--expect-sha256', sha], { DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups }, FAKE_ID_OK);
    expect(r.status).toBe(1);
    expect(r.out).toContain('SHA-256 mismatch');
  });

  it('B1: an archive swapped in the backup dir AFTER the SHA-256 check is never what gets decrypted', () => {
    // Attacker of ADR-015 §3: write access to PM_BACKUP_DIR only. The fake age
    // plays the race deterministically: when the restore starts age, it
    // renames a forged archive over the verified one, before age reads its input.
    const d = freshDir('swap');
    const { email: genuine } = seedDatabase(d.db);
    const { name, sha } = backupOf(d);
    const f = freshDir('swap-forged');
    const { email: forgedEmail } = seedDatabase(f.db);
    const forged = backupOf(f);
    const staged = join(d.backups, '.staged');
    copyFileSync(join(f.backups, forged.name), staged);
    rmSync(d.db);

    const r = runCli(['restore', '--archive', name, '--expect-sha256', sha], {
      DATABASE_URL: d.db,
      PM_BACKUP_TARGET: d.backups,
      FAKE_AGE_SWAP_FROM: staged,
      FAKE_AGE_SWAP_TO: join(d.backups, name),
    }, FAKE_ID_OK);

    // The swap really happened: the archive in the backup dir is now the forged one.
    expect(existsSync(staged)).toBe(false);
    expect(shaOf(join(d.backups, name))).toBe(forged.sha);
    // ...and the restore installed the GENUINE database, the one that was hashed.
    expect(r.status, r.out).toBe(0);
    const restored = readFileSync(d.db);
    expect(restored.includes(Buffer.from(genuine))).toBe(true);
    expect(restored.includes(Buffer.from(forgedEmail))).toBe(false);
    expect(readdirSync(d.data)).toEqual(['pm.db']);
  });

  it('R4/B1: age decrypts a private copy on the data volume; nothing is written to the backup dir', () => {
    const d = freshDir('spy');
    seedDatabase(d.db);
    const { name, sha } = backupOf(d);
    rmSync(d.db);
    const spy = join(d.data, '..', 'spy.txt');
    const r = runCli(['restore', '--archive', name, '--expect-sha256', sha], {
      DATABASE_URL: d.db,
      PM_BACKUP_TARGET: d.backups,
      FAKE_AGE_SPY: spy,
    }, FAKE_ID_OK);
    expect(r.status, r.out).toBe(0);
    const seen = readFileSync(spy, 'utf8').split('\n');
    const input = seen[0]!.replace(/^input=/, '');
    expect(input.startsWith(`${d.data}/.pm-restore-`)).toBe(true);
    expect(input.endsWith('.db.age')).toBe(true);
    const backupsAt = seen.slice(seen.indexOf('backups:') + 1, seen.indexOf('data:'));
    const dataAt = seen.slice(seen.indexOf('data:') + 1).filter(Boolean);
    expect(backupsAt.sort()).toEqual([name, `${name}.sha256`]); // no clear or sealed copy in the backup dir
    expect(dataAt.some((n) => /^\.pm-restore-\d+-\d+\.db$/.test(n))).toBe(true); // clear output on the data volume
    expect(readdirSync(d.data)).toEqual(['pm.db']); // both temporary files gone
    expect(readdirSync(d.backups).sort()).toEqual([name, `${name}.sha256`]);
  });

  it('R12: refuses an archive that is a symbolic link or not a regular file, even with the right SHA-256', () => {
    const d = freshDir('nonregular');
    seedDatabase(d.db);
    const { name, sha } = backupOf(d);
    const before = readFileSync(d.db);
    const env = { DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups };
    const elsewhere = join(d.data, '..', 'elsewhere.db.age');
    copyFileSync(join(d.backups, name), elsewhere);
    symlinkSync(elsewhere, join(d.backups, 'link.db.age'));
    mkdirSync(join(d.backups, 'dir.db.age'));
    for (const [archive, expected] of [
      ['link.db.age', /link\.db\.age is not a regular file/],
      ['dir.db.age', /dir\.db\.age is not a regular file/],
    ] as const) {
      const r = runCli(['restore', '--archive', archive, '--expect-sha256', sha], env, FAKE_ID_OK);
      expect(r.status, r.out).toBe(1);
      expect(r.out).toMatch(expected);
      expect(readdirSync(d.data)).toEqual(['pm.db']);
      expect(readFileSync(d.db).equals(before)).toBe(true);
    }
  });

  it('R3: refuses an archive whose database fails integrity_check; the data dir is untouched', () => {
    const d = freshDir('restore-integrity');
    seedDatabase(d.db);
    const bad = join(d.data, '..', 'bad.db');
    seedDatabase(bad);
    corruptIntegrity(bad);
    // Same format as the fake age's output: age v1 header line + gzip(database).
    const archive = join(d.backups, 'bad.db.age');
    writeFileSync(archive, Buffer.concat([Buffer.from(AGE_HEADER), gzipSync(readFileSync(bad))]), { mode: 0o600 });
    const before = readFileSync(d.db);
    const r = runCli(['restore', '--archive', 'bad.db.age', '--expect-sha256', shaOf(archive)], {
      DATABASE_URL: d.db,
      PM_BACKUP_TARGET: d.backups,
    }, FAKE_ID_OK);
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain('integrity_check reported 1 problem');
    expect(r.out).not.toContain('[restore] 3/7');
    expect(readdirSync(d.data)).toEqual(['pm.db']);
    expect(readFileSync(d.db).equals(before)).toBe(true);
  });

  it('refuses a backup whose schema is newer than the build (§7), and one that is not a database', () => {
    const d = freshDir('newer');
    seedDatabase(d.db);
    const sql = openTestSqlite(d.db);
    sql.prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)').run('ops-test-newer', BUILD_TAG + 1);
    sql.close();
    const { name, sha } = backupOf(d);
    expect(name).toContain(`-${BUILD_TAG + 1}.db.age`);
    const before = readFileSync(d.db);
    let r = runCli(['restore', '--archive', name, '--expect-sha256', sha], { DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups }, FAKE_ID_OK);
    expect(r.status).toBe(1);
    expect(r.out).toContain('database schema is newer than this build');
    expect(readdirSync(d.data)).toEqual(['pm.db']);
    expect(readFileSync(d.db).equals(before)).toBe(true);

    // An "archive" that decrypts to something that is not gzip/SQLite.
    const fake = join(d.backups, 'not-a-db.db.age');
    writeFileSync(fake, Buffer.concat([Buffer.from(AGE_HEADER), randomBytes(256)]), { mode: 0o600 });
    r = runCli(['restore', '--archive', 'not-a-db.db.age', '--expect-sha256', shaOf(fake)], { DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups }, FAKE_ID_OK);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/not a gzip-compressed database|age could not decrypt/);
    expect(readdirSync(d.data)).toEqual(['pm.db']);
  });

  it('usage errors exit 2', () => {
    const d = freshDir('usage');
    expect(runCli([], { DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups }).status).toBe(2);
    expect(runCli(['restore'], { DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups }).status).toBe(2);
    expect(runCli(['backup', 'extra'], { DATABASE_URL: d.db, PM_BACKUP_TARGET: d.backups }).status).toBe(2);
  });
});
