/**
 * BE-OPB-2 (t_0e20920b): additive migration for the pm-v1 verifier columns.
 *
 * Normative reference: architecture/adr/ADR-008-auth-protocol-pm-v1.md,
 * Part A §4.2 (Part C §9 confirms exactly three columns here; `token_gen`
 * ships later with the password-change card, not in this migration).
 *
 * Covers:
 *  - unit: the generated SQL is exactly three `ALTER TABLE users ADD`
 *    statements — no DROP, no retype, no other table touched;
 *  - unit: schema.ts declares the three columns as NOT NULL buffers;
 *  - integration: migration applies on an EMPTY database;
 *  - integration: migration applies on a database at the PREVIOUS schema
 *    (0000–0002) — every pre-existing column/index/table is preserved
 *    verbatim, the three columns are added as BLOB NOT NULL without default;
 *  - integration: NOT NULL is enforced at insert time; 32-byte buffers
 *    round-trip byte-exact;
 *  - integration (documented consequence of "no backfill", A §4.2): on a
 *    previous-schema DB that still holds user rows, the migration aborts
 *    and rolls back atomically — test accounts must be recreated.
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
const NEW_TAG = '0003_be_opb2_verifier_columns';
const NEW_COLUMNS = ['verifier_secret', 'server_salt', 'verifier_hash'] as const;

type SQLiteDatabase = InstanceType<typeof Database>;
type ColumnInfo = {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
};

function columns(sqlite: SQLiteDatabase, table: string): ColumnInfo[] {
  return sqlite.prepare(`PRAGMA table_info(${table})`).all() as ColumnInfo[];
}

/** Every schema object except the users table definition itself. */
function otherObjects(sqlite: SQLiteDatabase): Array<{ type: string; name: string; sql: string | null }> {
  return sqlite
    .prepare(
      "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE '__drizzle%' AND NOT (type = 'table' AND name = 'users') ORDER BY type, name",
    )
    .all() as Array<{ type: string; name: string; sql: string | null }>;
}

function migrationCount(sqlite: SQLiteDatabase): number {
  return (sqlite.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number }).n;
}

function openDb(): { sqlite: SQLiteDatabase; db: ReturnType<typeof drizzle<typeof schema>> } {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  return { sqlite, db: drizzle(sqlite, { schema }) };
}

/**
 * A copy of the migrations folder truncated around BE-OPB-2: `inclusive=false`
 * stops just before it (the "previous schema"), `inclusive=true` stops right
 * after it. BE-OPB-6 (t_b3c518e5) added 0004 after this migration; pinning the
 * folder keeps this suite about 0003 alone (0004 has its own suite,
 * migration-be-opb6.test.ts).
 */
function makeMigrationsDirAround(tmpRoot: string, inclusive: boolean): string {
  const dir = path.join(tmpRoot, inclusive ? 'migrations-own' : 'migrations-prev');
  fs.mkdirSync(path.join(dir, 'meta'), { recursive: true });
  const journal = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf-8'));
  const at = journal.entries.findIndex((e: { tag: string }) => e.tag === NEW_TAG);
  expect(at).toBe(3);
  const entries = journal.entries.slice(0, inclusive ? at + 1 : at);
  for (const e of entries) {
    fs.copyFileSync(path.join(MIGRATIONS_DIR, `${e.tag}.sql`), path.join(dir, `${e.tag}.sql`));
  }
  fs.writeFileSync(
    path.join(dir, 'meta', '_journal.json'),
    JSON.stringify({ ...journal, entries }, null, 2),
  );
  return dir;
}

function makePreviousMigrationsDir(tmpRoot: string): string {
  return makeMigrationsDirAround(tmpRoot, false);
}

const NOW_MS = 1_798_500_000_000;

function insertLegacyUser(sqlite: SQLiteDatabase, id: string): void {
  sqlite
    .prepare(
      `INSERT INTO users (id, email, username, salt, kdf_params, vault_key_encrypted, vault_key_iv, vault_key_tag, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      `${id}@example.test`,
      id,
      Buffer.alloc(16, 0x01),
      '{}',
      Buffer.alloc(48, 0x02),
      Buffer.alloc(12, 0x03),
      Buffer.alloc(16, 0x04),
      NOW_MS,
      NOW_MS,
    );
}

describe('BE-OPB-2: users verifier columns migration (ADR-008 A §4.2)', () => {
  let tmpRoot: string;
  let prevDir: string;
  let ownDir: string;

  beforeAll(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'be-opb2-'));
    prevDir = makePreviousMigrationsDir(tmpRoot);
    ownDir = makeMigrationsDirAround(tmpRoot, true);
  });

  afterAll(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  // ─── Unit: migration SQL + schema declaration ─────────────────────────

  describe('migration SQL (unit)', () => {
    const sqlPath = path.join(MIGRATIONS_DIR, `${NEW_TAG}.sql`);

    it('exists and is the fourth journal entry (idx 3)', () => {
      expect(fs.existsSync(sqlPath)).toBe(true);
      const journal = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf-8'));
      expect(journal.entries[3].tag).toBe(NEW_TAG);
    });

    it('is exactly three additive ALTER TABLE users ADD statements, BLOB NOT NULL, no default', () => {
      const statements = fs
        .readFileSync(sqlPath, 'utf-8')
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter(Boolean);
      expect(statements).toEqual([
        'ALTER TABLE `users` ADD `verifier_secret` blob NOT NULL;',
        'ALTER TABLE `users` ADD `server_salt` blob NOT NULL;',
        'ALTER TABLE `users` ADD `verifier_hash` blob NOT NULL;',
      ]);
    });

    it('contains no DROP, RENAME, table rebuild, DEFAULT or UPDATE (no column dropped/retyped, no backfill)', () => {
      const sql = fs.readFileSync(sqlPath, 'utf-8').toUpperCase();
      for (const forbidden of ['DROP', 'RENAME', 'CREATE TABLE', 'INSERT', 'UPDATE', 'DELETE', 'DEFAULT', '__NEW_']) {
        expect(sql).not.toContain(forbidden);
      }
    });

    it('does not add token_gen (ADR-008 C §9: ships with password change, in 0004 — BE-OPB-6)', () => {
      const sql = fs.readFileSync(sqlPath, 'utf-8');
      expect(sql).not.toContain('token_gen');
    });
  });

  describe('schema.ts declaration (unit)', () => {
    it('declares the three columns as NOT NULL blobs without default', () => {
      const cols = Object.fromEntries(getTableConfig(schema.users).columns.map((c) => [c.name, c]));
      for (const name of NEW_COLUMNS) {
        expect(cols[name], name).toBeDefined();
        expect(cols[name].getSQLType().toLowerCase()).toBe('blob');
        expect(cols[name].notNull).toBe(true);
        expect(cols[name].hasDefault).toBe(false);
      }
    });

    it('maps to camelCase TS properties used by the API (verifierSecret/serverSalt/verifierHash)', () => {
      expect(schema.users.verifierSecret.name).toBe('verifier_secret');
      expect(schema.users.serverSalt.name).toBe('server_salt');
      expect(schema.users.verifierHash.name).toBe('verifier_hash');
    });
  });

  // ─── Integration: empty DB ───────────────────────────────────────────

  describe('on an empty database (integration)', () => {
    let sqlite: SQLiteDatabase;
    let db: ReturnType<typeof drizzle<typeof schema>>;

    beforeAll(() => {
      ({ sqlite, db } = openDb());
      migrate(db, { migrationsFolder: ownDir });
    });

    afterAll(() => sqlite.close());

    it('applies all four migrations', () => {
      expect(migrationCount(sqlite)).toBe(4);
    });

    it('adds the three columns as BLOB NOT NULL with no default', () => {
      const byName = Object.fromEntries(columns(sqlite, 'users').map((c) => [c.name, c]));
      for (const name of NEW_COLUMNS) {
        expect(byName[name], name).toBeDefined();
        expect(byName[name].type.toUpperCase()).toBe('BLOB');
        expect(byName[name].notnull).toBe(1);
        expect(byName[name].dflt_value).toBeNull();
        expect(byName[name].pk).toBe(0);
      }
    });

    it('is idempotent: re-running migrate is a no-op', () => {
      migrate(db, { migrationsFolder: ownDir });
      expect(migrationCount(sqlite)).toBe(4);
    });

    it('rejects a user row missing any of the three columns (NOT NULL enforced)', () => {
      for (const missing of NEW_COLUMNS) {
        const present = NEW_COLUMNS.filter((c) => c !== missing);
        const id = `nn-${missing}`;
        expect(() =>
          sqlite
            .prepare(
              `INSERT INTO users (id, email, username, salt, kdf_params, vault_key_encrypted, vault_key_iv, vault_key_tag, created_at, updated_at, ${present.join(', ')})
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              id,
              `${id}@example.test`,
              id,
              Buffer.alloc(16, 0x01),
              '{}',
              Buffer.alloc(48, 0x02),
              Buffer.alloc(12, 0x03),
              Buffer.alloc(16, 0x04),
              NOW_MS,
              NOW_MS,
              Buffer.alloc(32, 0x05),
              Buffer.alloc(32, 0x06),
            ),
        ).toThrow(new RegExp(`NOT NULL constraint failed: users\\.${missing}`));
      }
    });

    it('stores and returns 32-byte buffers byte-exact through the Drizzle types', async () => {
      // Drizzle's insert/select use the CURRENT schema.ts (which has gained
      // token_gen in 0004, BE-OPB-6), so this round-trip runs on a database
      // migrated with the full folder.
      const full = openDb();
      migrate(full.db, { migrationsFolder: MIGRATIONS_DIR });
      const db = full.db;
      const verifierSecret = Buffer.alloc(32, 0x11);
      const serverSalt = Buffer.alloc(32, 0x22);
      const verifierHash = Buffer.alloc(32, 0x33);
      const now = new Date(NOW_MS);
      await db.insert(schema.users).values({
        id: 'roundtrip-user',
        email: 'roundtrip@example.test',
        username: 'roundtrip',
        salt: Buffer.alloc(16, 0x01),
        kdfParams: '{}',
        vaultKeyEncrypted: Buffer.alloc(48, 0x02),
        vaultKeyIv: Buffer.alloc(12, 0x03),
        vaultKeyTag: Buffer.alloc(16, 0x04),
        verifierSecret,
        serverSalt,
        verifierHash,
        createdAt: now,
        updatedAt: now,
      });
      const row = await db.query.users.findFirst({
        where: (u, { eq }) => eq(u.id, 'roundtrip-user'),
      });
      expect(row).toBeDefined();
      expect(Buffer.isBuffer(row!.verifierSecret)).toBe(true);
      expect(row!.verifierSecret.equals(verifierSecret)).toBe(true);
      expect(row!.serverSalt.equals(serverSalt)).toBe(true);
      expect(row!.verifierHash.equals(verifierHash)).toBe(true);
      expect(row!.verifierHash.length).toBe(32);
      full.sqlite.close();
    });
  });

  // ─── Integration: previous-schema DB ─────────────────────────────────

  describe('on a database at the previous schema (integration)', () => {
    let sqlite: SQLiteDatabase;
    let db: ReturnType<typeof drizzle<typeof schema>>;
    let usersBefore: ColumnInfo[];
    let othersBefore: ReturnType<typeof otherObjects>;

    beforeAll(() => {
      ({ sqlite, db } = openDb());
      migrate(db, { migrationsFolder: prevDir });
      usersBefore = columns(sqlite, 'users');
      othersBefore = otherObjects(sqlite);
    });

    afterAll(() => sqlite.close());

    it('starts at the previous schema: 3 migrations applied, no verifier columns', () => {
      expect(migrationCount(sqlite)).toBe(3);
      const names = usersBefore.map((c) => c.name);
      for (const name of NEW_COLUMNS) expect(names).not.toContain(name);
    });

    it('applies only the BE-OPB-2 migration on top', () => {
      migrate(db, { migrationsFolder: ownDir });
      expect(migrationCount(sqlite)).toBe(4);
    });

    it('preserves every pre-existing users column verbatim (no drop, no retype)', () => {
      const after = columns(sqlite, 'users');
      expect(after.slice(0, usersBefore.length)).toEqual(usersBefore);
      expect(after.slice(usersBefore.length).map((c) => c.name)).toEqual([...NEW_COLUMNS]);
    });

    it('adds the three columns as BLOB NOT NULL with no default', () => {
      const added = columns(sqlite, 'users').slice(usersBefore.length);
      for (const c of added) {
        expect(c.type.toUpperCase()).toBe('BLOB');
        expect(c.notnull).toBe(1);
        expect(c.dflt_value).toBeNull();
      }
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

  // ─── Integration: previous schema WITH rows (no-backfill consequence) ─

  describe('on a previous-schema database that still holds user rows (integration)', () => {
    it('aborts and rolls back atomically — no backfill; test accounts must be recreated (A §4.2)', () => {
      const { sqlite, db } = openDb();
      migrate(db, { migrationsFolder: prevDir });
      insertLegacyUser(sqlite, 'legacyuser');
      const before = columns(sqlite, 'users');

      let err: unknown;
      try {
        migrate(db, { migrationsFolder: ownDir });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(Error);
      // Drizzle wraps the driver error; SQLite's reason is on `.cause`.
      expect((err as Error).message).toContain('ALTER TABLE `users` ADD `verifier_secret` blob NOT NULL');
      expect(String((err as Error & { cause?: unknown }).cause)).toMatch(
        /Cannot add a NOT NULL column with default value NULL/,
      );

      // Nothing half-applied: still at the previous schema, row intact.
      expect(migrationCount(sqlite)).toBe(3);
      expect(columns(sqlite, 'users')).toEqual(before);
      expect((sqlite.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n).toBe(1);

      // Documented remedy: recreate test accounts, then migrate.
      sqlite.exec('DELETE FROM users');
      migrate(db, { migrationsFolder: ownDir });
      expect(migrationCount(sqlite)).toBe(4);
      sqlite.close();
    });
  });
});
