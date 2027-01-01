/**
 * Schema version of a database versus the build — ADR-015 §7 and §8 (t_41f1c1ec).
 *
 * Drizzle records every applied migration in `__drizzle_migrations` with
 * `created_at` = the journal entry's `when` (milliseconds). `migrate()` only
 * applies the local migrations newer than the newest recorded one, so:
 *   - database tag  < build tag  → migrations are pending (§8 takes a snapshot);
 *   - database tag == build tag  → up to date;
 *   - database tag  > build tag  → the database is NEWER than this build. Drizzle
 *     would apply nothing and raise no error, and the API would serve a schema
 *     it does not know: §7 refuses it (migration runner and restore).
 *
 * The "schema tag" used in archive and snapshot names is that same number.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';

/** The exact refusal text of ADR-015 §7 (the drill greps for it). */
export const SCHEMA_NEWER_MESSAGE = 'database schema is newer than this build';

/** Newest `when` of migrations/meta/_journal.json: the schema this build knows. */
export function journalSchemaTag(migrationsFolder: string): number {
  const raw = readFileSync(join(migrationsFolder, 'meta', '_journal.json'), 'utf8');
  const journal = JSON.parse(raw) as { entries?: Array<{ when?: unknown }> };
  const whens = (journal.entries ?? [])
    .map((e) => e.when)
    .filter((w): w is number => typeof w === 'number' && Number.isSafeInteger(w) && w > 0);
  if (whens.length === 0) throw new Error('the migrations journal has no entries');
  return Math.max(...whens);
}

/**
 * Newest applied migration of an open database, or `null` when no migration was
 * ever applied (no `__drizzle_migrations` table, or an empty one).
 */
export function databaseSchemaTag(sql: Database.Database): number | null {
  const table = sql
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'")
    .get();
  if (!table) return null;
  const row = sql.prepare('SELECT max(created_at) AS tag FROM __drizzle_migrations').get() as
    | { tag: number | bigint | string | null }
    | undefined;
  if (!row || row.tag === null) return null;
  const tag = Number(row.tag);
  if (!Number.isSafeInteger(tag)) throw new Error('__drizzle_migrations holds a non-integer created_at');
  return tag;
}

export type SchemaState = 'pending' | 'up-to-date' | 'newer';

/** Compare a database tag (null = nothing applied) with the build's tag. */
export function compareSchema(databaseTag: number | null, buildTag: number): SchemaState {
  if (databaseTag === null || databaseTag < buildTag) return 'pending';
  if (databaseTag === buildTag) return 'up-to-date';
  return 'newer';
}
