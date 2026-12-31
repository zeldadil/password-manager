/** @fileoverview Throwaway Fastify server on a migrated temp SQLite file, for
 * the pm-v1 auth suites (BE-OPB-5, t_ee73a91a). Each call owns its DB file. */

import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as schema from '../../src/schema';
import { createServer, type CreateServerOptions } from '../../src/server';
import { setTestDbOverride, type Db } from '../../src/db';
import { openTestSqlite } from './test-sqlite';

export interface TestServer {
  server: ReturnType<typeof createServer>;
  db: Db;
  close(): Promise<void>;
}

export async function createTestServer(
  prefix: string,
  opts: CreateServerOptions = { logger: false },
  /** Runs after createServer() and BEFORE ready(): root hooks added here are
   * inherited by every route plugin (e.g. an onResponse probe). */
  beforeReady?: (server: ReturnType<typeof createServer>) => void,
): Promise<TestServer> {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const dbPath = join(dir, 'test.db');

  // Both connections (migration setup + live) skip commit fsyncs: throwaway
  // DB, see test-sqlite.ts (t_25ca2862).
  const setup = openTestSqlite(dbPath);
  migrate(drizzle(setup, { schema }), { migrationsFolder: `${import.meta.dirname}/../../migrations` });
  setup.close();

  const sql = openTestSqlite(dbPath);
  const db = drizzle(sql, { schema });
  setTestDbOverride(db);

  const server = createServer(opts);
  beforeReady?.(server);
  await server.ready();

  return {
    server,
    db,
    async close() {
      await server.close();
      sql.close();
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    },
  };
}
