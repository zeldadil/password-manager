/**
 * @fileoverview Guard (t_ddc5026f): the root web integration suite opens its
 * throwaway temp-file DBs only through openTestSqlite().
 *
 * openTestSqlite() (apps/services/api/tests/helpers/test-sqlite.ts) sets
 * foreign_keys = ON and synchronous = OFF, so a commit does not wait on an
 * fsync (architect decision on t_16a926da, measurements in
 * tests/evidence/t_25ca2862/). Both pragmas are per connection, so the
 * migration setup connection AND the live connection must each go through the
 * helper. The api suites have the same guard in
 * apps/services/api/tests/test-db-pragmas.test.ts, which does not scan this
 * directory.
 */

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const WEB_DIR = import.meta.dirname;
const SELF = 'test-db-pragmas.test.ts';

const suiteFiles = readdirSync(WEB_DIR)
  .filter((f) => /\.test\.tsx?$/.test(f) && f !== SELF)
  .sort();

/** Raw better-sqlite3 opens on a file path; `:memory:` never fsyncs. */
const RAW_FILE_OPEN_RE = /new Database\((?!\s*['"]:memory:['"])/;

describe('web integration test DBs go through openTestSqlite() (t_ddc5026f)', () => {
  it('the scan really walks the suite', () => {
    // 7 files built a temp DB when this guard was added.
    expect(suiteFiles.filter((f) => readFileSync(join(WEB_DIR, f), 'utf8').includes('setTestDbOverride(')).length)
      .toBeGreaterThanOrEqual(7);
  });

  it('no file opens a temp-file DB with a raw new Database(', () => {
    const offenders = suiteFiles.flatMap((f) =>
      readFileSync(join(WEB_DIR, f), 'utf8')
        .split('\n')
        .map((line, i) => ({ line, at: `${f}:${i + 1}` }))
        .filter(({ line }) => RAW_FILE_OPEN_RE.test(line))
        .map(({ at }) => at),
    );
    expect(offenders).toEqual([]);
  });

  it('every file that installs a test DB opens its setup and live connections with openTestSqlite()', () => {
    const missing = suiteFiles
      .map((f) => ({ f, src: readFileSync(join(WEB_DIR, f), 'utf8') }))
      .filter(({ src }) => src.includes('setTestDbOverride('))
      .filter(({ src }) => (src.match(/\bopenTestSqlite\(/g) ?? []).length < 2)
      .map(({ f }) => f);
    expect(missing).toEqual([]);
  });
});
