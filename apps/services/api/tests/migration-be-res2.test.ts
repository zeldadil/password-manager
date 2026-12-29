/**
 * BE-RES-2 (t_7d75c413): migration 0005 — unique index on resources
 * (vault_id, secret_iv).
 *
 * Normative reference: architecture/adr/ADR-010-resource-secret-format.md §10
 * (an IV is unique within a vault) and Consequences ("existing dev databases
 * ... are test data and are not migrated: reset dev databases").
 *
 * Covers:
 *  - unit: the generated SQL is exactly ONE `CREATE UNIQUE INDEX` — no DROP,
 *    no table rebuild, no data statement;
 *  - unit: schema.ts declares the index as unique on (vault_id, secret_iv);
 *  - integration: applies on an EMPTY database; the index is UNIQUE, partial-
 *    free, and allows the same IV in two different vaults;
 *  - integration: applies on a PREVIOUS-schema database (0000–0004) holding
 *    resources with distinct IVs; rows survive byte-exact, nothing else moves;
 *  - integration: on a previous-schema database where one vault already holds
 *    a duplicate IV, the migration FAILS and rolls back atomically (the
 *    documented "reset dev databases" case of ADR-010).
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
const NEW_TAG = '0005_be_res2_resource_iv_unique';
const INDEX = 'uq_resources_vault_secret_iv';

type SQLiteDatabase = InstanceType<typeof Database>;

const migrationCount = (sqlite: SQLiteDatabase) =>
  (sqlite.prepare('SELECT COUNT(*) AS n FROM __drizzle_migrations').get() as { n: number }).n;

const objectsExceptIndex = (sqlite: SQLiteDatabase) =>
  sqlite
    .prepare(`SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE '__drizzle%' AND name != ? ORDER BY type, name`)
    .all(INDEX);

function openDb() {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  return { sqlite, db: drizzle(sqlite, { schema }) };
}

/** The migrations folder truncated around BE-RES-2 (see migration-be-opb6). */
function makeMigrationsDirAround(tmpRoot: string, inclusive: boolean): string {
  const dir = path.join(tmpRoot, inclusive ? 'migrations-own' : 'migrations-prev');
  fs.mkdirSync(path.join(dir, 'meta'), { recursive: true });
  const journal = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf-8'));
  const at = journal.entries.findIndex((e: { tag: string }) => e.tag === NEW_TAG);
  expect(at).toBe(5);
  const entries = journal.entries.slice(0, inclusive ? at + 1 : at);
  for (const e of entries) {
    fs.copyFileSync(path.join(MIGRATIONS_DIR, `${e.tag}.sql`), path.join(dir, `${e.tag}.sql`));
  }
  fs.writeFileSync(path.join(dir, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }, null, 2));
  return dir;
}

const NOW_MS = 1_798_500_000_000;

/** Raw SQL inserts: Drizzle would add columns a previous schema lacks. */
function seedUserAndVault(sqlite: SQLiteDatabase, tag: string): string {
  const userId = `user-${tag}`;
  const vaultId = `vault-${tag}`;
  sqlite
    .prepare(
      `INSERT INTO users (id, email, username, salt, kdf_params, vault_key_encrypted, vault_key_iv, vault_key_tag,
         verifier_secret, server_salt, verifier_hash, created_at, updated_at)
       VALUES (?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      userId,
      `${tag}@example.test`,
      userId,
      Buffer.alloc(16, 0x01),
      Buffer.alloc(32, 0x02),
      Buffer.alloc(12, 0x03),
      Buffer.alloc(16, 0x04),
      Buffer.alloc(32, 0x05),
      Buffer.alloc(32, 0x06),
      Buffer.alloc(32, 0x07),
      NOW_MS,
      NOW_MS,
    );
  sqlite
    .prepare('INSERT INTO vaults (id, owner_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(vaultId, userId, `vault ${tag}`, NOW_MS, NOW_MS);
  return vaultId;
}

function insertResource(sqlite: SQLiteDatabase, id: string, vaultId: string, ivByte: number): void {
  const ownerId = (sqlite.prepare('SELECT owner_id FROM vaults WHERE id = ?').get(vaultId) as { owner_id: string }).owner_id;
  sqlite
    .prepare(
      `INSERT INTO resources (id, vault_id, owner_id, name, type, secret_ciphertext, secret_iv, secret_tag, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'password-and-description', ?, ?, ?, ?, ?)`,
    )
    .run(id, vaultId, ownerId, `res ${id}`, Buffer.alloc(8, 0x11), Buffer.alloc(12, ivByte), Buffer.alloc(16, 0x22), NOW_MS, NOW_MS);
}

describe('BE-RES-2: resources (vault_id, secret_iv) unique index (ADR-010 §10)', () => {
  let tmpRoot: string;
  let prevDir: string;
  let ownDir: string;

  beforeAll(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'be-res2-'));
    prevDir = makeMigrationsDirAround(tmpRoot, false);
    ownDir = makeMigrationsDirAround(tmpRoot, true);
  });

  afterAll(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  describe('migration SQL + schema (unit)', () => {
    const sqlPath = path.join(MIGRATIONS_DIR, `${NEW_TAG}.sql`);

    it('exists and is the sixth journal entry', () => {
      expect(fs.existsSync(sqlPath)).toBe(true);
      const journal = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf-8'));
      expect(journal.entries[5].tag).toBe(NEW_TAG);
    });

    it('is exactly one CREATE UNIQUE INDEX on resources (vault_id, secret_iv)', () => {
      const statements = fs
        .readFileSync(sqlPath, 'utf-8')
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter(Boolean);
      expect(statements).toEqual([
        'CREATE UNIQUE INDEX `uq_resources_vault_secret_iv` ON `resources` (`vault_id`,`secret_iv`);',
      ]);
    });

    it('contains no DROP, RENAME, table rebuild, INSERT, UPDATE or DELETE', () => {
      const sql = fs.readFileSync(sqlPath, 'utf-8').toUpperCase();
      for (const forbidden of ['DROP', 'RENAME', 'CREATE TABLE', 'INSERT', 'UPDATE', 'DELETE', '__NEW_']) {
        expect(sql).not.toContain(forbidden);
      }
    });

    it('schema.ts declares the index as unique on (vault_id, secret_iv), with no WHERE clause', () => {
      const idx = getTableConfig(schema.resources).indexes.find((i) => i.config.name === INDEX);
      expect(idx).toBeDefined();
      expect(idx!.config.unique).toBe(true);
      expect(idx!.config.where).toBeUndefined();
      expect(idx!.config.columns.map((c) => (c as { name: string }).name)).toEqual(['vault_id', 'secret_iv']);
    });
  });

  describe('on an empty database (integration)', () => {
    it('applies all six migrations; the index is UNIQUE on (vault_id, secret_iv); same IV allowed across vaults', () => {
      const { sqlite, db } = openDb();
      migrate(db, { migrationsFolder: ownDir });
      expect(migrationCount(sqlite)).toBe(6);

      const list = sqlite.prepare('PRAGMA index_list(resources)').all() as Array<{ name: string; unique: number; partial: number }>;
      const entry = list.find((i) => i.name === INDEX);
      expect(entry).toMatchObject({ unique: 1, partial: 0 });
      const cols = (sqlite.prepare(`PRAGMA index_info(${INDEX})`).all() as Array<{ name: string }>).map((c) => c.name);
      expect(cols).toEqual(['vault_id', 'secret_iv']);

      const v1 = seedUserAndVault(sqlite, 'e1');
      const v2 = seedUserAndVault(sqlite, 'e2');
      insertResource(sqlite, 'r1', v1, 0xa1);
      insertResource(sqlite, 'r2', v2, 0xa1); // same IV, other vault: allowed
      expect(() => insertResource(sqlite, 'r3', v1, 0xa1)).toThrow(
        /UNIQUE constraint failed: resources\.vault_id, resources\.secret_iv/,
      );
      sqlite.close();
    });
  });

  describe('on a previous-schema database holding resources with distinct IVs (integration)', () => {
    let sqlite: SQLiteDatabase;
    let db: ReturnType<typeof drizzle<typeof schema>>;
    let othersBefore: unknown[];
    let rowsBefore: unknown[];

    beforeAll(() => {
      ({ sqlite, db } = openDb());
      migrate(db, { migrationsFolder: prevDir });
      const v1 = seedUserAndVault(sqlite, 'p1');
      const v2 = seedUserAndVault(sqlite, 'p2');
      insertResource(sqlite, 'pa', v1, 0x01);
      insertResource(sqlite, 'pb', v1, 0x02);
      insertResource(sqlite, 'pc', v2, 0x01); // same IV as pa, other vault
      othersBefore = objectsExceptIndex(sqlite);
      rowsBefore = sqlite.prepare('SELECT * FROM resources ORDER BY id').all();
    });

    afterAll(() => sqlite.close());

    it('starts at the previous schema: 5 migrations, no unique index', () => {
      expect(migrationCount(sqlite)).toBe(5);
      const names = (sqlite.prepare('PRAGMA index_list(resources)').all() as Array<{ name: string }>).map((i) => i.name);
      expect(names).not.toContain(INDEX);
    });

    it('applies only BE-RES-2 on top', () => {
      migrate(db, { migrationsFolder: ownDir });
      expect(migrationCount(sqlite)).toBe(6);
    });

    it('keeps every resource row byte-exact and every other object untouched', () => {
      expect(sqlite.prepare('SELECT * FROM resources ORDER BY id').all()).toEqual(rowsBefore);
      expect(objectsExceptIndex(sqlite)).toEqual(othersBefore);
    });
  });

  describe('on a previous-schema database where one vault already reuses an IV (integration)', () => {
    it('the migration fails and rolls back atomically — reset such dev databases (ADR-010 Consequences)', () => {
      const { sqlite, db } = openDb();
      migrate(db, { migrationsFolder: prevDir });
      const v = seedUserAndVault(sqlite, 'd1');
      insertResource(sqlite, 'da', v, 0x33);
      insertResource(sqlite, 'db', v, 0x33);

      let caught: unknown;
      try {
        migrate(db, { migrationsFolder: ownDir });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeDefined();
      const reason = String((caught as { cause?: unknown }).cause ?? caught);
      expect(reason).toMatch(/UNIQUE constraint failed: resources\.vault_id, resources\.secret_iv/);
      expect(migrationCount(sqlite)).toBe(5);
      const names = (sqlite.prepare('PRAGMA index_list(resources)').all() as Array<{ name: string }>).map((i) => i.name);
      expect(names).not.toContain(INDEX);
      expect((sqlite.prepare('SELECT COUNT(*) AS n FROM resources').get() as { n: number }).n).toBe(2);
      sqlite.close();
    });
  });
});
