/**
 * BE-OPB-6 (t_b3c518e5): additive migration for `users.token_gen`.
 *
 * Normative reference: architecture/adr/ADR-008-auth-protocol-pm-v1.md,
 * Part B §5 (`token_gen INTEGER NOT NULL default 0`) and Part C §9 (fourth new
 * column, additive, ships with the password-change implementation).
 *
 * Covers:
 *  - unit: the generated SQL is exactly ONE `ALTER TABLE users ADD token_gen
 *    integer DEFAULT 0 NOT NULL` — no DROP, no retype, no other table;
 *  - unit: schema.ts declares tokenGen as NOT NULL integer with default 0;
 *  - integration: applies on an EMPTY database;
 *  - integration: applies on a database at the PREVIOUS schema (0000–0003)
 *    that HOLDS user rows — unlike 0003, the DEFAULT backfills existing rows
 *    with 0, every pre-existing column/table/index is preserved verbatim;
 *  - integration: an insert that omits token_gen gets 0; NULL is refused.
 *
 * Synthetic data only (SEC-001 AR-4): fixed-pattern buffers, .test domains.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import * as schema from '../src/schema';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, '..', 'migrations');
const NEW_TAG = '0004_be_opb6_token_gen';

type SQLiteDatabase = InstanceType<typeof Database>;
type ColumnInfo = { cid: number; name: string; type: string; notnull: number; dflt_value: string | null; pk: number };

const columns = (sqlite: SQLiteDatabase, table: string) =>
  sqlite.prepare(`PRAGMA table_info(${table})`).all() as ColumnInfo[];

const otherObjects = (sqlite: SQLiteDatabase) =>
  sqlite
    .prepare(
      "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE '__drizzle%' AND NOT (type = 'table' AND name = 'users') ORDER BY type, name",
    )
    .all();

const migrationCount = (sqlite: SQLiteDatabase) =>
  (sqlite.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number }).n;

function openDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  return { sqlite, db: drizzle(sqlite, { schema }) };
}

/** A copy of the migrations folder truncated around BE-OPB-6: `inclusive=false`
 * stops just before it (the "previous schema"), `inclusive=true` right after
 * it, so later migrations (0005+, each with its own suite) don't change the
 * counts and objects this suite pins. */
function makeMigrationsDirAround(tmpRoot: string, inclusive: boolean): string {
  const dir = path.join(tmpRoot, inclusive ? 'migrations-own' : 'migrations-prev');
  fs.mkdirSync(path.join(dir, 'meta'), { recursive: true });
  const journal = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf-8'));
  const at = journal.entries.findIndex((e: { tag: string }) => e.tag === NEW_TAG);
  expect(at).toBe(4);
  const entries = journal.entries.slice(0, inclusive ? at + 1 : at);
  for (const e of entries) {
    fs.copyFileSync(path.join(MIGRATIONS_DIR, `${e.tag}.sql`), path.join(dir, `${e.tag}.sql`));
  }
  fs.writeFileSync(path.join(dir, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }, null, 2));
  return dir;
}

function makePreviousMigrationsDir(tmpRoot: string): string {
  return makeMigrationsDirAround(tmpRoot, false);
}

/** Set in beforeAll: the migrations folder up to and including BE-OPB-6. */
let ownDir: string;

const NOW_MS = 1_798_500_000_000;

function insertUserWithoutTokenGen(sqlite: SQLiteDatabase, id: string): void {
  sqlite
    .prepare(
      `INSERT INTO users (id, email, username, salt, kdf_params, vault_key_encrypted, vault_key_iv, vault_key_tag,
         verifier_secret, server_salt, verifier_hash, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      `${id}@example.test`,
      id,
      Buffer.alloc(16, 0x01),
      '{}',
      Buffer.alloc(32, 0x02),
      Buffer.alloc(12, 0x03),
      Buffer.alloc(16, 0x04),
      Buffer.alloc(32, 0x05),
      Buffer.alloc(32, 0x06),
      Buffer.alloc(32, 0x07),
      NOW_MS,
      NOW_MS,
    );
}

describe('BE-OPB-6: users.token_gen migration (ADR-008 B §5, C §9)', () => {
  let tmpRoot: string;
  let prevDir: string;

  beforeAll(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'be-opb6-'));
    prevDir = makePreviousMigrationsDir(tmpRoot);
    ownDir = makeMigrationsDirAround(tmpRoot, true);
  });

  afterAll(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  describe('migration SQL + schema (unit)', () => {
    const sqlPath = path.join(MIGRATIONS_DIR, `${NEW_TAG}.sql`);

    it('exists and is the fifth journal entry', () => {
      expect(fs.existsSync(sqlPath)).toBe(true);
      const journal = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf-8'));
      expect(journal.entries[4].tag).toBe(NEW_TAG);
    });

    it('is exactly one additive ALTER TABLE users ADD token_gen integer DEFAULT 0 NOT NULL', () => {
      const statements = fs
        .readFileSync(sqlPath, 'utf-8')
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter(Boolean);
      expect(statements).toEqual(['ALTER TABLE `users` ADD `token_gen` integer DEFAULT 0 NOT NULL;']);
    });

    it('contains no DROP, RENAME, table rebuild, INSERT, UPDATE or DELETE', () => {
      const sql = fs.readFileSync(sqlPath, 'utf-8').toUpperCase();
      for (const forbidden of ['DROP', 'RENAME', 'CREATE TABLE', 'INSERT', 'UPDATE', 'DELETE', '__NEW_']) {
        expect(sql).not.toContain(forbidden);
      }
    });

    it('schema.ts declares users.tokenGen → token_gen, integer NOT NULL default 0', () => {
      const col = getTableConfig(schema.users).columns.find((c) => c.name === 'token_gen');
      expect(col).toBeDefined();
      expect(schema.users.tokenGen.name).toBe('token_gen');
      expect(col!.getSQLType().toLowerCase()).toBe('integer');
      expect(col!.notNull).toBe(true);
      expect(col!.hasDefault).toBe(true);
      expect(col!.default).toBe(0);
    });
  });

  describe('on an empty database (integration)', () => {
    it('applies all five migrations; token_gen is INTEGER NOT NULL DEFAULT 0; omitted → 0, NULL refused', () => {
      const { sqlite, db } = openDb();
      migrate(db, { migrationsFolder: ownDir });
      expect(migrationCount(sqlite)).toBe(5);
      const col = columns(sqlite, 'users').find((c) => c.name === 'token_gen')!;
      expect(col.type.toUpperCase()).toBe('INTEGER');
      expect(col.notnull).toBe(1);
      expect(col.dflt_value).toBe('0');

      insertUserWithoutTokenGen(sqlite, 'fresh-user');
      expect(sqlite.prepare("SELECT token_gen FROM users WHERE id = 'fresh-user'").get()).toEqual({ token_gen: 0 });
      expect(() => sqlite.prepare("UPDATE users SET token_gen = NULL WHERE id = 'fresh-user'").run()).toThrow(
        /NOT NULL constraint failed: users\.token_gen/,
      );
      sqlite.close();
    });
  });

  describe('on a previous-schema database that holds user rows (integration)', () => {
    let sqlite: SQLiteDatabase;
    let db: ReturnType<typeof drizzle<typeof schema>>;
    let usersBefore: ColumnInfo[];
    let othersBefore: unknown[];
    let rowsBefore: unknown[];

    beforeAll(() => {
      ({ sqlite, db } = openDb());
      migrate(db, { migrationsFolder: prevDir });
      insertUserWithoutTokenGen(sqlite, 'existing-a');
      insertUserWithoutTokenGen(sqlite, 'existing-b');
      usersBefore = columns(sqlite, 'users');
      othersBefore = otherObjects(sqlite);
      rowsBefore = sqlite.prepare('SELECT * FROM users ORDER BY id').all();
    });

    afterAll(() => sqlite.close());

    it('starts at the previous schema: 4 migrations, no token_gen', () => {
      expect(migrationCount(sqlite)).toBe(4);
      expect(usersBefore.map((c) => c.name)).not.toContain('token_gen');
    });

    it('applies only BE-OPB-6 on top, WITHOUT failing on existing rows (DEFAULT backfills)', () => {
      migrate(db, { migrationsFolder: ownDir });
      expect(migrationCount(sqlite)).toBe(5);
    });

    it('existing rows get token_gen = 0 and keep every other value byte-exact', () => {
      const after = sqlite.prepare('SELECT * FROM users ORDER BY id').all() as Array<Record<string, unknown>>;
      expect(after.map((r) => r.token_gen)).toEqual([0, 0]);
      expect(after.map(({ token_gen: _g, ...rest }) => rest)).toEqual(rowsBefore);
    });

    it('preserves every pre-existing users column verbatim; token_gen appended last', () => {
      const after = columns(sqlite, 'users');
      expect(after.slice(0, usersBefore.length)).toEqual(usersBefore);
      expect(after.slice(usersBefore.length).map((c) => c.name)).toEqual(['token_gen']);
    });

    it('leaves every other table and index untouched', () => {
      expect(otherObjects(sqlite)).toEqual(othersBefore);
    });

    it('yields the same users table as a fresh migration of an empty DB', () => {
      const fresh = openDb();
      migrate(fresh.db, { migrationsFolder: ownDir });
      expect(columns(sqlite, 'users')).toEqual(columns(fresh.sqlite, 'users'));
      fresh.sqlite.close();
    });
  });
});
