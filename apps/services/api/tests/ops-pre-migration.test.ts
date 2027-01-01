/**
 * ADR-015 §7 (database newer than the build) and §8 (automatic snapshot
 * before a migration) — t_41f1c1ec.
 *
 * Unit level: src/ops/pre-migration.ts on real SQLite files (expiry clock,
 * at most one snapshot, disk-space refusal). Process level: the migration
 * runner src/migrate.ts spawned exactly as the API container's start command
 * runs it (`--pre-migration-snapshot`), on temp databases. Synthetic data only.
 */

import { afterAll, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from '../src/schema';
import { openTestSqlite } from './helpers/test-sqlite';
import { journalSchemaTag } from '../src/ops/schema-version';

// Pass-through spy on statfsSync so one test can simulate a full disk.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const statfsSync = vi.fn(actual.statfsSync);
  return { ...actual, statfsSync, default: { ...actual, statfsSync } };
});
import * as fs from 'node:fs';
import {
  FIRST_START_SUFFIX,
  SNAPSHOT_MAX_AGE_MS,
  expirePreMigrationSnapshots,
  listPreMigrationFiles,
  recordFirstStart,
  takePreMigrationSnapshot,
} from '../src/ops/pre-migration';
import { OpsError } from '../src/ops/sqlite-file';

const API_DIR = join(import.meta.dirname, '..');
const MIGRATIONS = join(API_DIR, 'migrations');
const BUILD_TAG = journalSchemaTag(MIGRATIONS);
const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta', '_journal.json'), 'utf8')) as {
  entries: Array<{ when: number }>;
};
const PREV_TAG = journal.entries.map((e) => e.when).sort((a, b) => a - b).at(-2)!;
const DAY = 24 * 60 * 60 * 1000;

const tmp = mkdtempSync(join(tmpdir(), 'pm-t41f1c1ec-pm-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let seq = 0;
function freshDb(): { dir: string; db: string } {
  const dir = join(tmp, `d${++seq}`);
  mkdirSync(dir, { mode: 0o700 });
  return { dir, db: join(dir, 'pm.db') };
}

function migrated(path: string): void {
  const sql = openTestSqlite(path);
  try {
    migrate(drizzle(sql, { schema }), { migrationsFolder: MIGRATIONS });
  } finally {
    sql.close();
  }
}

/**
 * A database of the previous schema version: a fresh file migrated with a copy
 * of the migrations folder minus the newest journal entry. Generic on purpose:
 * undoing the newest migration by hand breaks as soon as it is one SQLite
 * cannot reverse in place (0006 adds a REFERENCES column, which DROP COLUMN
 * refuses). Only the database file is replaced; snapshots next to it stay.
 */
const PREV_MIGRATIONS = (() => {
  const dir = join(tmp, 'migrations-previous');
  cpSync(MIGRATIONS, dir, { recursive: true });
  const path = join(dir, 'meta', '_journal.json');
  const j = JSON.parse(readFileSync(path, 'utf8')) as { entries: Array<{ tag: string }> };
  const newest = j.entries.pop()!;
  rmSync(join(dir, `${newest.tag}.sql`));
  writeFileSync(path, JSON.stringify(j));
  return dir;
})();

function previousVersion(path: string): void {
  for (const f of [path, `${path}-journal`, `${path}-wal`, `${path}-shm`]) rmSync(f, { force: true });
  const sql = openTestSqlite(path);
  try {
    migrate(drizzle(sql, { schema }), { migrationsFolder: PREV_MIGRATIONS });
  } finally {
    sql.close();
  }
}

function appliedCount(path: string): number {
  const sql = openTestSqlite(path);
  try {
    return (sql.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }).n;
  } finally {
    sql.close();
  }
}

const names = (dir: string) => readdirSync(dir).sort();
const mode = (p: string) => (statSync(p).mode & 0o777).toString(8);
const noLog = () => {};

describe('pre-migration snapshot (§8), unit', () => {
  it('takes one snapshot 0600, replaces the previous one and its record', () => {
    const { dir, db } = freshDb();
    migrated(db);
    writeFileSync(`${db}.pre-migration-1`, 'old', { mode: 0o600 });
    writeFileSync(`${db}.pre-migration-1${FIRST_START_SUFFIX}`, new Date().toISOString(), { mode: 0o600 });
    const snap = takePreMigrationSnapshot(db, 42, noLog);
    expect(snap).toBe(`${db}.pre-migration-42`);
    expect(names(dir)).toEqual(['pm.db', 'pm.db.pre-migration-42']);
    expect(mode(snap)).toBe('600');
  });

  it('stops before migrating when free space < database size + 10 %', () => {
    const { dir, db } = freshDb();
    migrated(db);
    vi.mocked(fs.statfsSync).mockReturnValueOnce({ bavail: 1, bsize: 1 } as unknown as fs.StatsFs);
    expect(() => takePreMigrationSnapshot(db, 1, noLog)).toThrow(OpsError);
    expect(() => {
      vi.mocked(fs.statfsSync).mockReturnValueOnce({ bavail: 1, bsize: 1 } as unknown as fs.StatsFs);
      takePreMigrationSnapshot(db, 1, noLog);
    }).toThrow(/not enough free space .* database size \+ 10 %/);
    expect(names(dir)).toEqual(['pm.db']);
  });

  it('expiry: 7 days after the recorded first start, not before; no record → kept', () => {
    expect(SNAPSHOT_MAX_AGE_MS).toBe(7 * DAY);
    const { dir, db } = freshDb();
    const now = Date.UTC(2027, 0, 10);
    writeFileSync(`${db}.pre-migration-5`, 'snap', { mode: 0o600 });

    expect(expirePreMigrationSnapshots(db, now, noLog)).toEqual([]); // no record yet
    recordFirstStart(db, now - 6 * DAY);
    expect(mode(`${db}.pre-migration-5${FIRST_START_SUFFIX}`)).toBe('600');
    expect(expirePreMigrationSnapshots(db, now, noLog)).toEqual([]);
    expect(expirePreMigrationSnapshots(db, now - 6 * DAY + 7 * DAY - 1, noLog)).toEqual([]);
    const deleted = expirePreMigrationSnapshots(db, now - 6 * DAY + 7 * DAY, noLog);
    expect(deleted.map((p) => p.split('/').pop()).sort()).toEqual([
      'pm.db.pre-migration-5',
      `pm.db.pre-migration-5${FIRST_START_SUFFIX}`,
    ]);
    expect(names(dir)).toEqual([]);
  });

  it('expiry: an unreadable record counts as expired; orphan records and .tmp leftovers go', () => {
    const { dir, db } = freshDb();
    writeFileSync(`${db}.pre-migration-5`, 'snap');
    writeFileSync(`${db}.pre-migration-5${FIRST_START_SUFFIX}`, 'not a date');
    writeFileSync(`${db}.pre-migration-6${FIRST_START_SUFFIX}`, new Date().toISOString());
    writeFileSync(`${db}.pre-migration-7.tmp`, 'partial');
    writeFileSync(`${db}.pre-migration-notes`, 'not ours');
    expirePreMigrationSnapshots(db, Date.now(), noLog);
    expect(names(dir)).toEqual(['pm.db.pre-migration-notes']);
  });

  it('recordFirstStart never moves an existing date', () => {
    const { db } = freshDb();
    writeFileSync(`${db}.pre-migration-5`, 'snap');
    recordFirstStart(db, Date.UTC(2027, 0, 1));
    recordFirstStart(db, Date.UTC(2027, 0, 5));
    expect(readFileSync(`${db}.pre-migration-5${FIRST_START_SUFFIX}`, 'utf8').trim()).toBe('2027-01-01T00:00:00.000Z');
    expect(listPreMigrationFiles(db).records).toHaveLength(1);
  });
});

function runMigrate(db: string, withSnapshot = true): { status: number | null; out: string } {
  const r = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'src/migrate.ts', ...(withSnapshot ? ['--pre-migration-snapshot'] : [])],
    { cwd: API_DIR, encoding: 'utf8', env: { PATH: process.env.PATH, DATABASE_URL: db }, timeout: 60_000 },
  );
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe('migration runner (§7, §8), as the start command runs it', () => {
  it('first start, no database: migrates, takes no snapshot', () => {
    const { dir, db } = freshDb();
    const r = runMigrate(db);
    expect(r.status, r.out).toBe(0);
    expect(names(dir)).toEqual(['pm.db']);
    expect(appliedCount(db)).toBe(journal.entries.length);
  });

  it('schema up to date: no snapshot', () => {
    const { dir, db } = freshDb();
    migrated(db);
    const r = runMigrate(db);
    expect(r.status, r.out).toBe(0);
    expect(names(dir)).toEqual(['pm.db']);
  });

  it('pending migration: exactly one snapshot of the PREVIOUS schema, 0600, dated after the migration', () => {
    const { dir, db } = freshDb();
    migrated(db);
    previousVersion(db);
    const r = runMigrate(db);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain(`pre-migration snapshot written: pm.db.pre-migration-${PREV_TAG}`);
    expect(names(dir)).toEqual([
      'pm.db',
      `pm.db.pre-migration-${PREV_TAG}`,
      `pm.db.pre-migration-${PREV_TAG}${FIRST_START_SUFFIX}`,
    ]);
    const snap = join(dir, `pm.db.pre-migration-${PREV_TAG}`);
    expect(mode(snap)).toBe('600');
    expect(mode(`${snap}${FIRST_START_SUFFIX}`)).toBe('600');
    expect(appliedCount(db)).toBe(journal.entries.length);
    expect(appliedCount(snap)).toBe(journal.entries.length - 1); // the snapshot is the pre-migration state

    // A second pending migration replaces it: still exactly one.
    previousVersion(db);
    expect(runMigrate(db).status).toBe(0);
    expect(listPreMigrationFiles(db).snapshots).toHaveLength(1);
  });

  it('an expired snapshot is deleted at start', () => {
    const { dir, db } = freshDb();
    migrated(db);
    previousVersion(db);
    expect(runMigrate(db).status).toBe(0);
    writeFileSync(join(dir, `pm.db.pre-migration-${PREV_TAG}${FIRST_START_SUFFIX}`), new Date(Date.now() - 8 * DAY).toISOString());
    const r = runMigrate(db);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain('expired');
    expect(names(dir)).toEqual(['pm.db']);
  });

  it('without --pre-migration-snapshot (pnpm migrate): never a snapshot', () => {
    const { dir, db } = freshDb();
    migrated(db);
    previousVersion(db);
    expect(runMigrate(db, false).status).toBe(0);
    expect(names(dir)).toEqual(['pm.db']);
  });

  it('database newer than the build: refused with the §7 message, nothing changed', () => {
    const { dir, db } = freshDb();
    migrated(db);
    const sql = openTestSqlite(db);
    sql.prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)').run('test-newer', BUILD_TAG + 1);
    sql.close();
    const before = readFileSync(db);
    for (const withSnapshot of [true, false]) {
      const r = runMigrate(db, withSnapshot);
      expect(r.status).toBe(1);
      expect(r.out).toContain('database schema is newer than this build');
    }
    expect(names(dir)).toEqual(['pm.db']);
    expect(readFileSync(db).equals(before)).toBe(true);
  });

  it('a snapshot that fails its integrity check stops the start before migrating', () => {
    const { dir, db } = freshDb();
    migrated(db);
    previousVersion(db);
    const sql = openTestSqlite(db);
    sql.exec('PRAGMA foreign_keys = OFF;');
    sql
      .prepare('INSERT INTO sessions (id, user_id, refresh_token_hash, expires_at, created_at, updated_at) VALUES (?, ?, ?, 1, 1, 1)')
      .run('s-orphan', 'u-missing', 'h');
    sql.close();
    const r = runMigrate(db);
    expect(r.status).toBe(1);
    expect(r.out).toContain('refused before migrating: foreign_key_check reported 1 violation');
    expect(appliedCount(db)).toBe(journal.entries.length - 1); // nothing migrated
    expect(names(dir)).toEqual(['pm.db']); // no snapshot, no leftover
  });
});
