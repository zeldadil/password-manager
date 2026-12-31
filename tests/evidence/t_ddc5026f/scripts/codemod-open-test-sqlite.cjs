// One-off codemod (t_ddc5026f): route every temp-file DB connection of the root
// web integration suite through openTestSqlite() (foreign_keys=ON +
// synchronous=OFF), like t_25ca2862 did for the api suites.
//
//   const x = new Database(p);
//   x.exec('PRAGMA foreign_keys = ON;');
// becomes
//   const x = openTestSqlite(p);
//
// and `import Database from 'better-sqlite3';` becomes the helper import when
// nothing else in the file uses `Database`. Exits non-zero if a file does not
// end up with exactly 2 converted sites and no raw `new Database(`.
// Usage (repo root): node tests/evidence/t_ddc5026f/scripts/codemod-open-test-sqlite.cjs
const { readFileSync, writeFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

const DIR = 'tests/integration/web';
const HELPER_IMPORT = "import { openTestSqlite } from '../../../apps/services/api/tests/helpers/test-sqlite';";
const SITE_RE = /const (\w+) = new Database\((\w+)\);\n(\s*)\1\.exec\('PRAGMA foreign_keys = ON;'\);\n/g;

let failed = false;
for (const name of readdirSync(DIR).filter((f) => /\.test\.tsx?$/.test(f)).sort()) {
  const path = join(DIR, name);
  const before = readFileSync(path, 'utf8');
  let sites = 0;
  let after = before.replace(SITE_RE, (_m, v, p) => {
    sites += 1;
    return `const ${v} = openTestSqlite(${p});\n`;
  });
  if (sites === 0) continue;
  const rest = after.replace("import Database from 'better-sqlite3';", '');
  if (!/\bDatabase\b/.test(rest)) {
    after = after.replace("import Database from 'better-sqlite3';", HELPER_IMPORT);
  } else {
    after = after.replace("import Database from 'better-sqlite3';", `import Database from 'better-sqlite3';\n${HELPER_IMPORT}`);
  }
  const raw = (after.match(/new Database\(/g) || []).length;
  const ok = sites === 2 && raw === 0;
  if (!ok) failed = true;
  writeFileSync(path, after);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${path}: ${sites} site(s) converted, ${raw} raw new Database( left`);
}
process.exit(failed ? 1 : 0);
