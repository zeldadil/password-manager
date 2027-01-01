/**
 * Automatic snapshot before a migration — ADR-015 §8 (t_41f1c1ec; used by
 * SEC-001 AR-5, rollback by restore).
 *
 * Called by the migration runner when the API start command
 * (docker-start.sh) passes `--pre-migration-snapshot`, and by the daily backup
 * command for the expiry (§8: "two paths delete an expired snapshot").
 *
 * Files, next to the live database `<db>` (e.g. /data/pm.db), all 0600:
 *   <db>.pre-migration-<schema tag>               the snapshot (not encrypted, §8)
 *   <db>.pre-migration-<schema tag>.first-start   ISO date the migrated version
 *                                                 first started (expiry clock)
 *   <db>.pre-migration-<schema tag>.tmp           in-progress copy, never kept
 *
 * Rules (§8): at most ONE snapshot; none on a first start (no database yet);
 * none when the schema is up to date; free space >= size + 10 % or the start
 * stops before migrating; a snapshot or integrity failure stops the start;
 * deleted 7 days after the migrated version first started.
 *
 * "First started successfully" is recorded when the start command's migration
 * step has succeeded, i.e. right before it `exec`s the server (the start
 * script cannot run code after the exec).
 */

import { readdirSync, readFileSync, renameSync, statfsSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { OpsError, checkDatabase, fileSize, removeIfExists, snapshotDatabase } from './sqlite-file';

export const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const FIRST_START_SUFFIX = '.first-start';

type Log = (line: string) => void;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface PreMigrationFiles {
  /** Snapshot paths (normally 0 or 1). */
  snapshots: string[];
  /** `.first-start` record paths. */
  records: string[];
  /** Leftover `.tmp` copies of an interrupted snapshot. */
  partials: string[];
}

/** List the §8 files that belong to `dbPath` (strict name match, nothing else). */
export function listPreMigrationFiles(dbPath: string): PreMigrationFiles {
  const dir = dirname(dbPath);
  const base = escapeRe(basename(dbPath));
  const snap = new RegExp(`^${base}\\.pre-migration-\\d+$`);
  const rec = new RegExp(`^${base}\\.pre-migration-\\d+${escapeRe(FIRST_START_SUFFIX)}$`);
  const tmp = new RegExp(`^${base}\\.pre-migration-\\d+\\.tmp$`);
  const out: PreMigrationFiles = { snapshots: [], records: [], partials: [] };
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names.sort()) {
    if (snap.test(name)) out.snapshots.push(join(dir, name));
    else if (rec.test(name)) out.records.push(join(dir, name));
    else if (tmp.test(name)) out.partials.push(join(dir, name));
  }
  return out;
}

export function snapshotPathFor(dbPath: string, schemaTag: number | null): string {
  return `${dbPath}.pre-migration-${schemaTag ?? 0}`;
}

/**
 * Delete the expired snapshot(s): a record older than 7 days, or a record that
 * cannot be read as a date (only this code writes it; an unreadable one is
 * treated as expired so the old-wrap exposure stays bounded). A snapshot
 * WITHOUT a record is kept: its migration has not started successfully yet,
 * and it is the operator's rollback. Orphan records and `.tmp` leftovers are
 * removed. Returns the deleted paths.
 */
export function expirePreMigrationSnapshots(dbPath: string, now: number, log: Log): string[] {
  const files = listPreMigrationFiles(dbPath);
  const deleted: string[] = [];
  const drop = (p: string) => {
    removeIfExists(p);
    deleted.push(p);
  };
  for (const partial of files.partials) drop(partial);
  for (const snapshot of files.snapshots) {
    const record = snapshot + FIRST_START_SUFFIX;
    if (!files.records.includes(record)) continue;
    let started = Number.NaN;
    try {
      started = Date.parse(readFileSync(record, 'utf8').trim());
    } catch {
      // unreadable → expired (see above)
    }
    const expired = Number.isNaN(started) || now - started >= SNAPSHOT_MAX_AGE_MS;
    if (expired) {
      drop(snapshot);
      drop(record);
      log(`pre-migration snapshot ${basename(snapshot)} expired (7 days after the first start): deleted`);
    }
  }
  for (const record of files.records) {
    const snapshot = record.slice(0, -FIRST_START_SUFFIX.length);
    if (!files.snapshots.includes(snapshot) && !deleted.includes(record)) drop(record);
  }
  return deleted;
}

/**
 * Take the §8 snapshot of `dbPath` (which holds schema `schemaTag`) before a
 * migration. Throws OpsError (the start must stop) on low disk space, a
 * failed copy or a failed integrity check. On success exactly one snapshot
 * exists: the new one replaces any previous one, and its record is removed
 * (the new migration has not started yet).
 */
export function takePreMigrationSnapshot(dbPath: string, schemaTag: number | null, log: Log): string {
  const size = fileSize(dbPath);
  const needed = Math.ceil(size * 1.1);
  const fs = statfsSync(dirname(dbPath));
  const free = Number(fs.bavail) * Number(fs.bsize);
  if (free < needed) {
    throw new OpsError(
      `not enough free space in ${dirname(dbPath)} for the pre-migration snapshot ` +
        `(${free} bytes free, ${needed} needed = database size + 10 %); free some space, nothing was migrated`,
    );
  }
  const final = snapshotPathFor(dbPath, schemaTag);
  const partial = `${final}.tmp`;
  removeIfExists(partial);
  try {
    snapshotDatabase(dbPath, partial);
    checkDatabase(partial);
  } catch (err: unknown) {
    removeIfExists(partial);
    throw err instanceof OpsError ? err : new OpsError(err instanceof Error ? err.message : 'snapshot failed');
  }
  const previous = listPreMigrationFiles(dbPath);
  for (const p of [...previous.snapshots, ...previous.records]) removeIfExists(p);
  renameSync(partial, final);
  log(`pre-migration snapshot written: ${basename(final)} (mode 0600, kept 7 days after the first start)`);
  return final;
}

/** After a successful migration: date every snapshot that has no record yet. */
export function recordFirstStart(dbPath: string, now: number): void {
  const files = listPreMigrationFiles(dbPath);
  for (const snapshot of files.snapshots) {
    const record = snapshot + FIRST_START_SUFFIX;
    if (files.records.includes(record)) continue;
    writeFileSync(record, `${new Date(now).toISOString()}\n`, { mode: 0o600, flag: 'wx' });
  }
}
