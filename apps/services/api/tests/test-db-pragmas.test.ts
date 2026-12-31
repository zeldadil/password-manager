/** @fileoverview Guard for the test-DB fsync decision (t_25ca2862, architect
 * decision on t_16a926da).
 *
 * Throwaway test SQLite files run with `PRAGMA synchronous = OFF` (no fsync at
 * commit), which removes the disk-stall flake class of t_d1de2712. That
 * setting is allowed for TEST databases only: production keeps SQLite's
 * durable default. This file pins both halves:
 *   - every temp-file test connection (createTestServer's migration setup and
 *     live connections, and the hand-rolled suites) goes through
 *     openTestSqlite(), which sets synchronous=OFF;
 *   - no file under src/ sets synchronous to OFF, and the production
 *     createDb() connection is not OFF at runtime.
 */

import { describe, it, expect, vi, afterAll } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

// Pass-through spy: record the synchronous/foreign_keys values of every
// connection openTestSqlite() hands out (the setup connection is closed by
// createTestServer before we could look at it).
const opened = vi.hoisted(() => [] as Array<{ synchronous: unknown; foreignKeys: unknown }>);
vi.mock('./helpers/test-sqlite', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./helpers/test-sqlite')>();
  return {
    openTestSqlite: (path: string) => {
      const sql = actual.openTestSqlite(path);
      opened.push({
        synchronous: sql.pragma('synchronous', { simple: true }),
        foreignKeys: sql.pragma('foreign_keys', { simple: true }),
      });
      return sql;
    },
  };
});

import { openTestSqlite } from './helpers/test-sqlite';
import { createTestServer } from './helpers/test-server';
import { createDb } from '../src/db';

const API_DIR = join(import.meta.dirname, '..');
const SRC_DIR = join(API_DIR, 'src');
const TESTS_DIR = join(API_DIR, 'tests');
const SYNC_OFF = 0; // PRAGMA synchronous: 0 = OFF, 1 = NORMAL, 2 = FULL, 3 = EXTRA

const tmp = mkdtempSync(join(tmpdir(), 'pm-t25ca2862-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'node_modules' ? [] : tsFiles(p);
    return /\.(ts|mts|cts|js|mjs|cjs)$/.test(name) ? [p] : [];
  });
}

/** Statements that set `synchronous` to OFF, in any SQLite spelling: the
 * value OFF or 0, in a PRAGMA statement or a better-sqlite3 pragma() string. */
const SYNC_OFF_RE = /\bsynchronous\b\s*=\s*['"`]?\s*(off|0)\b/i;

describe('test DBs: PRAGMA synchronous = OFF (t_25ca2862)', () => {
  it('openTestSqlite() turns commit fsyncs off and keeps foreign keys on', () => {
    const sql = openTestSqlite(join(tmp, 'helper.db'));
    try {
      expect(sql.pragma('synchronous', { simple: true })).toBe(SYNC_OFF);
      expect(sql.pragma('foreign_keys', { simple: true })).toBe(1);
    } finally {
      sql.close();
    }
  });

  it('createTestServer(): the migration setup connection AND the live connection are both OFF', async () => {
    opened.length = 0;
    const t = await createTestServer('pm-t25ca2862-srv-');
    try {
      // Exactly two connections: migrate setup (closed) + live (kept).
      expect(opened).toEqual([
        { synchronous: SYNC_OFF, foreignKeys: 1 },
        { synchronous: SYNC_OFF, foreignKeys: 1 },
      ]);
      expect(t.db.$client.pragma('synchronous', { simple: true })).toBe(SYNC_OFF);
      expect(t.db.$client.pragma('foreign_keys', { simple: true })).toBe(1);
      // The live connection sees the schema the setup connection migrated.
      expect(t.db.$client.prepare('SELECT count(*) AS n FROM users').get()).toEqual({ n: 0 });
    } finally {
      await t.close();
    }
  });

  it('no test opens a temp-file DB without openTestSqlite() (pragma is per connection)', () => {
    const helper = join(TESTS_DIR, 'helpers', 'test-sqlite.ts');
    const offenders = tsFiles(TESTS_DIR)
      .filter((p) => p !== helper)
      .flatMap((p) =>
        readFileSync(p, 'utf8')
          .split('\n')
          .map((line, i) => ({ line, at: `${relative(API_DIR, p)}:${i + 1}` }))
          .filter(({ line }) => /new Database\(/.test(line) && !/new Database\(\s*['"]:memory:['"]/.test(line))
          .map(({ at }) => at),
      );
    expect(offenders).toEqual([]);
  });
});

describe('production keeps durable commits (t_25ca2862 guard)', () => {
  it('the guard pattern catches every spelling of synchronous=OFF (negative controls)', () => {
    for (const bad of [
      "client.exec('PRAGMA synchronous = OFF;');",
      'client.exec(`PRAGMA synchronous=off`);',
      "client.pragma('synchronous = 0');",
      'client.pragma("synchronous=OFF")',
      "client.exec('pragma main.synchronous = 0')",
    ]) {
      expect(bad, bad).toMatch(SYNC_OFF_RE);
    }
    for (const fine of [
      "client.exec('PRAGMA synchronous = FULL;');",
      "client.pragma('synchronous = NORMAL');",
      'ONE synchronous better-sqlite3 transaction',
      'The function is synchronous and takes the caller transaction',
    ]) {
      expect(fine, fine).not.toMatch(SYNC_OFF_RE);
    }
  });

  it('no file under src/ sets PRAGMA synchronous to OFF', () => {
    const files = tsFiles(SRC_DIR);
    expect(files.length).toBeGreaterThan(10); // the scan really walks src/
    expect(files.some((p) => p.endsWith(join('src', 'db.ts')))).toBe(true);
    const hits = files.flatMap((p) =>
      readFileSync(p, 'utf8')
        .split('\n')
        .map((line, i) => ({ line, at: `${relative(API_DIR, p)}:${i + 1}` }))
        .filter(({ line }) => SYNC_OFF_RE.test(line))
        .map(({ at, line }) => `${at}: ${line.trim()}`),
    );
    expect(hits).toEqual([]);
  });

  it('the production createDb() connection is not synchronous=OFF', () => {
    const db = createDb(join(tmp, 'prod-path.db'));
    try {
      expect(db.$client.pragma('synchronous', { simple: true })).not.toBe(SYNC_OFF);
    } finally {
      db.$client.close();
    }
  });
});
