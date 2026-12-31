/** @fileoverview Open a THROWAWAY test SQLite file (t_25ca2862).
 *
 * Every connection a test opens on a temp DB file goes through here: the
 * migration setup connection and the live connection the server uses.
 *
 * `PRAGMA synchronous = OFF`: SQLite no longer fsyncs at each commit. The
 * test DBs used the default rollback journal with `synchronous = FULL`, so
 * each write transaction waited on a disk fsync. Under disk pressure on a CI
 * runner, KDF-free write-heavy tests went from ~90 ms to seconds and crossed
 * the 5 s timeout (t_d1de2712, evidence in tests/evidence/t_d1de2712/).
 * Durability does not matter for a DB that is deleted after the test, and no
 * test asserts crash durability.
 *
 * TESTS ONLY (architect decision on t_16a926da). Production `src/db.ts` keeps
 * SQLite's durable default, and tests/test-db-pragmas.test.ts fails if any
 * file under src/ sets `synchronous` to OFF.
 *
 * The pragma is per connection (not stored in the file), so it must be set on
 * every connection, which is why tests open file DBs only through this helper.
 */

import Database from 'better-sqlite3';

export function openTestSqlite(path: string): Database.Database {
  const sql = new Database(path);
  sql.exec('PRAGMA foreign_keys = ON;');
  sql.exec('PRAGMA synchronous = OFF;');
  return sql;
}
