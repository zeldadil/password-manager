/**
 * SQLite file operations shared by the ADR-015 backup, restore and
 * pre-migration snapshot (t_41f1c1ec). No cryptography here: the database
 * already holds only ADR-010 ciphertext and wrapped keys; encryption of the
 * archive is age's job (backup.ts), never project code.
 *
 * Every file written here is created under the caller's `umask 077` AND
 * chmod'ed 0600 right after, because `docker exec` / `compose run` start from
 * umask 022 (SEC-001 Vector 1, t_8ec891a1).
 */

import Database from 'better-sqlite3';
import { chmodSync, existsSync, statSync, unlinkSync } from 'node:fs';
import { databaseSchemaTag } from './schema-version';

/** A refusal the operator must read: printed as is, never with a stack. */
export class OpsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpsError';
  }
}

/** Set the process umask so every file is 0600 and every directory 0700. */
export function restrictUmask(): void {
  process.umask(0o077);
}

/** Remove a file if it exists; never throws on a missing file. */
export function removeIfExists(path: string): void {
  try {
    unlinkSync(path);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/**
 * Hot-consistent snapshot of a live database — ADR-015 §1: `VACUUM INTO` runs
 * inside one read transaction, so the copy never holds a half-written page
 * (a plain file copy could). The source is opened read-only: the snapshot can
 * never modify the live file. `dest` must not exist.
 */
export function snapshotDatabase(source: string, dest: string): void {
  if (existsSync(dest)) throw new OpsError(`snapshot target already exists: ${dest}`);
  const sql = new Database(source, { readonly: true, fileMustExist: true });
  try {
    sql.prepare('VACUUM INTO ?').run(dest);
  } catch (err: unknown) {
    removeIfExists(dest);
    throw new OpsError(`snapshot of ${source} failed: ${err instanceof Error ? err.message : 'unknown error'}`);
  } finally {
    sql.close();
  }
  chmodSync(dest, 0o600);
}

export interface CheckedDatabase {
  /** Newest applied migration (`null` = no migration recorded). */
  schemaTag: number | null;
}

/**
 * ADR-015 §1 / §5 step 3: `PRAGMA integrity_check`, then
 * `PRAGMA foreign_key_check`. Any finding refuses the file.
 */
export function checkDatabase(path: string): CheckedDatabase {
  let sql: Database.Database;
  try {
    sql = new Database(path, { readonly: true, fileMustExist: true });
  } catch (err: unknown) {
    throw new OpsError(`cannot open ${path} as SQLite: ${err instanceof Error ? err.message : 'unknown error'}`);
  }
  try {
    let integrity: unknown[];
    try {
      integrity = sql.pragma('integrity_check') as unknown[];
    } catch (err: unknown) {
      throw new OpsError(`integrity_check failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    }
    const ok =
      integrity.length === 1 && (integrity[0] as { integrity_check?: unknown }).integrity_check === 'ok';
    if (!ok) throw new OpsError(`integrity_check reported ${integrity.length} problem(s)`);
    const fk = sql.pragma('foreign_key_check') as unknown[];
    if (fk.length > 0) throw new OpsError(`foreign_key_check reported ${fk.length} violation(s)`);
    return { schemaTag: databaseSchemaTag(sql) };
  } finally {
    sql.close();
  }
}

/**
 * ADR-015 §6: a restore must not bring back sessions revoked since the backup.
 * Deletes every row of `refresh_tokens` and `sessions` in ONE transaction, on
 * the restored file, before the API can open it. Returns the deleted counts.
 */
export function purgeSessions(path: string): { sessions: number; refreshTokens: number } {
  const sql = new Database(path, { fileMustExist: true });
  try {
    const has = (name: string) =>
      !!sql.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
    return sql.transaction(() => {
      const refreshTokens = has('refresh_tokens') ? sql.prepare('DELETE FROM refresh_tokens').run().changes : 0;
      const sessions = has('sessions') ? sql.prepare('DELETE FROM sessions').run().changes : 0;
      return { sessions, refreshTokens };
    })();
  } finally {
    sql.close();
  }
}

/** Size in bytes, 0 when the file does not exist. */
export function fileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}
