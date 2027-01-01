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
 * session purge, move-aside — without any cryptography. Synthetic data only
 * (AR-4).
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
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
      'mode=$1; shift',
      'if [ "$mode" = --encrypt ]; then',
      '  out=""',
      '  while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift 2;; -r) [ "$2" = "age1' + 'z'.repeat(58) + '" ] && { cat >/dev/null; echo "age: error: malformed recipient" >&2; exit 1; }; shift 2;; *) shift;; esac; done',
      `  { echo "${AGE_HEADER.trimEnd()}"; cat; } > "$out"`,
      'elif [ "$mode" = --decrypt ]; then',
      '  id=$(cat)',
      '  if [ "$id" != "FAKE_ID_OK" ]; then echo "age: error: no identity matched any of the recipients" >&2; exit 1; fi',
      '  tail -c +23 "$3"',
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
    const failed = runCli(['backup'], { ...env, PM_BACKUP_RECIPIENT: `age1${'z'.repeat(58)}` });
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
