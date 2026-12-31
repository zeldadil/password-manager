// Mutation check of tests/integration/web/test-db-pragmas.test.ts (t_ddc5026f).
// Each mutant edits ONE converted suite file (from-string must occur exactly
// once), runs only the guard file, records pass/fail, and restores the file in
// `finally`. A mutant that yields "No test files"/a syntax error is invalid.
// Usage (repo root): node tests/evidence/t_ddc5026f/scripts/mutants.cjs
const { readFileSync, writeFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');

const W = 'tests/integration/web/';
const MUTANTS = [
  {
    id: 'G1',
    what: 'token-refresh: live connection back to a raw new Database(dbPath)',
    file: W + 'token-refresh.integration.test.ts',
    from: 'const sql = openTestSqlite(dbPath);',
    to: "const sql = new (require('better-sqlite3'))(dbPath);",
    // `new (require(...))(` is not `new Database(`: this one must be caught by
    // the "setup AND live via openTestSqlite" count, not the raw-open scan.
  },
  {
    id: 'G2',
    what: 'auth-flow: migration setup connection back to a raw new Database(dbPath)',
    file: W + 'auth-flow.integration.test.tsx',
    from: 'const setupDb = openTestSqlite(dbPath);',
    to: 'const setupDb = new Database(dbPath);',
  },
];

const results = [];
for (const m of MUTANTS) {
  const orig = readFileSync(m.file, 'utf8');
  const n = orig.split(m.from).length - 1;
  if (n !== 1) {
    results.push(`${m.id} INVALID: from-string occurs ${n} times in ${m.file}`);
    continue;
  }
  try {
    writeFileSync(m.file, orig.replace(m.from, m.to));
    const r = spawnSync(
      'npx',
      ['vitest', 'run', '--config', W + 'vitest.config.ts', W + 'test-db-pragmas.test.ts'],
      { encoding: 'utf8' },
    );
    const out = (r.stdout + r.stderr).replace(/\x1b\[[0-9;]*m/g, '');
    const failing = out.split('\n').filter((l) => /^\s*(×|✗|FAIL)\s/.test(l)).map((l) => l.trim());
    const tests = (out.match(/^\s+Tests .*$/m) || ['(no Tests line)'])[0].trim();
    const verdict = r.status === 0 ? 'SURVIVED (guard green)' : /No test files/.test(out) ? 'INVALID' : 'KILLED (guard red)';
    results.push(`${m.id} ${verdict} — ${m.what}\n    ${tests}\n    ${failing.join('\n    ')}`);
  } finally {
    writeFileSync(m.file, orig);
  }
}
console.log(results.join('\n'));
