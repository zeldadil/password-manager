#!/usr/bin/env node
/**
 * validate-mermaid.selftest.mjs — DOC-001e.4 (t_b99a4111) non-vacuity proof for scripts/qa/validate-mermaid.mjs.
 *
 *   A. Block extraction (pure function, no Chromium): ``` and ~~~ fences, longer fences, info string with
 *      extra words, a mermaid fence nested inside another fenced block (content, not a diagram), lookalike
 *      languages, unclosed fence.
 *   B. File selection (subprocess with --list, in a throwaway git repository): tracked `*.md` only, minus
 *      `tests/evidence/**` and `scripts/qa/fixtures/**`; untracked files are ignored; unknown option = exit 2.
 *   C. Real rendering (subprocess, real mmdc + Chromium):
 *        scripts/qa/fixtures/mermaid-valid.md  → exit 0, 1 block rendered (the nested broken block is ignored)
 *        scripts/qa/fixtures/mermaid-broken.md → exit 1, the FAIL line names the file and line 7, and the
 *                                                Mermaid parse error is printed
 *
 * Exit 0 = all cases pass · exit 1 = at least one case failed (printed with detail).
 * Usage: node scripts/qa/validate-mermaid.selftest.mjs [--verbose]
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractMermaidBlocks } from './validate-mermaid.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const VALIDATOR = join(HERE, 'validate-mermaid.mjs');
const FIXTURES = join(HERE, 'fixtures');
const VERBOSE = process.argv.includes('--verbose');

let failed = 0;
let passed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed += 1;
    console.log(`PASS ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL ${name}${detail ? `\n${detail}` : ''}`);
  }
}

// ---------------------------------------------------------------- A. extraction
const DIAGRAM = 'flowchart LR\n  A --> B';
const cases = [
  ['A1 backtick fence', `# T\n\n\`\`\`mermaid\n${DIAGRAM}\n\`\`\`\n`, [3], []],
  ['A2 tilde fence', `~~~mermaid\n${DIAGRAM}\n~~~\n`, [1], []],
  ['A3 info string with extra words', `\`\`\`mermaid title="x"\n${DIAGRAM}\n\`\`\`\n`, [1], []],
  ['A4 upper-case language + indented fence', `   \`\`\`Mermaid\n${DIAGRAM}\n   \`\`\`\n`, [1], []],
  ['A5 longer closing fence closes', `\`\`\`mermaid\n${DIAGRAM}\n\`\`\`\`\`\n`, [1], []],
  [
    'A6 mermaid fence nested in a longer fence is content',
    `\`\`\`\`markdown\n\`\`\`mermaid\n${DIAGRAM}\n\`\`\`\n\`\`\`\`\n`,
    [],
    [],
  ],
  ['A7 mermaid fence nested in a tilde fence is content', `~~~text\n\`\`\`mermaid\n${DIAGRAM}\n\`\`\`\n~~~\n`, [], []],
  ['A8 lookalike languages are not diagrams', `\`\`\`mermaidx\nx\n\`\`\`\n\`\`\`text\nmermaid\n\`\`\`\n`, [], []],
  ['A9 shorter fence does not close', `\`\`\`\`mermaid\n${DIAGRAM}\n\`\`\`\nmore\n\`\`\`\`\n`, [1], []],
  ['A10 unclosed mermaid fence is reported', `text\n\`\`\`mermaid\n${DIAGRAM}\n`, [], [2]],
  ['A11 two blocks, CRLF line endings', `\`\`\`mermaid\r\n${DIAGRAM}\r\n\`\`\`\r\n\r\n\`\`\`mermaid\r\nA\r\n\`\`\`\r\n`, [1, 6], []],
];
for (const [name, text, lines, unclosed] of cases) {
  const r = extractMermaidBlocks(text);
  const got = r.blocks.map((b) => b.line);
  check(
    name,
    JSON.stringify(got) === JSON.stringify(lines) && JSON.stringify(r.unclosed) === JSON.stringify(unclosed),
    `  expected blocks ${JSON.stringify(lines)} unclosed ${JSON.stringify(unclosed)}, got ${JSON.stringify(got)} ${JSON.stringify(r.unclosed)}`,
  );
}
check('A12 block body is the diagram source', extractMermaidBlocks(cases[0][1]).blocks[0]?.code === DIAGRAM);

// ---------------------------------------------------------------- B. file selection
function run(args, cwd) {
  const r = spawnSync(process.execPath, [VALIDATOR, ...args], { cwd, encoding: 'utf8' });
  if (VERBOSE) console.log(`--- ${args.join(' ')} (exit ${r.status})\n${r.stdout}${r.stderr}`);
  return r;
}

const repo = mkdtempSync(join(tmpdir(), 'validate-mermaid-selftest-'));
try {
  const block = `\`\`\`mermaid\n${DIAGRAM}\n\`\`\`\n`;
  const files = {
    'README.md': `# Root\n\n${block}`,
    'docs/guide.md': `# Guide\n\ntext\n\n${block}`,
    'docs/no-diagram.md': '# Nothing\n',
    'tests/evidence/t_x/log.md': `# Evidence\n\n${block}`,
    'scripts/qa/fixtures/broken.md': `# Fixture\n\n${block}`,
    'docs/notes.txt': block,
  };
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(repo, dirname(p)), { recursive: true });
    writeFileSync(join(repo, p), c);
  }
  const git = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' });
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=selftest', '-c', 'user.email=selftest@example.test', 'commit', '-q', '-m', 'fixture');
  writeFileSync(join(repo, 'docs/untracked.md'), `# Untracked\n\n${block}`);

  const r = run(['--list'], repo);
  const listed = (r.stdout.match(/^BLOCK .*$/gm) || []).map((l) => l.replace(/^BLOCK /, '').replace(/ \(.*$/, ''));
  check(
    'B1 --list: tracked .md only, evidence/fixtures/untracked/non-md excluded',
    r.status === 0 && JSON.stringify(listed) === JSON.stringify(['README.md:3', 'docs/guide.md:5']),
    `  exit ${r.status}, listed ${JSON.stringify(listed)}\n${r.stdout}${r.stderr}`,
  );
  check('B2 --list reports the scanned file count', /3 Markdown file\(s\) scanned, 2 mermaid block\(s\) found/.test(r.stdout), r.stdout);
  const bad = run(['--nope'], repo);
  check('B3 unknown option exits 2', bad.status === 2, `  exit ${bad.status}`);
  const missing = run(['docs/missing.md'], repo);
  check('B4 missing file argument exits 2', missing.status === 2, `  exit ${missing.status}`);
} finally {
  rmSync(repo, { recursive: true, force: true });
}

// ---------------------------------------------------------------- C. real rendering
const ok = run([join(FIXTURES, 'mermaid-valid.md')], HERE);
check(
  'C1 valid fixture renders (exit 0, 1 block, nested broken block ignored)',
  ok.status === 0 && /1 mermaid block\(s\) found/.test(ok.stdout) && /all 1 mermaid block\(s\) rendered/.test(ok.stdout),
  `  exit ${ok.status}\n${ok.stdout}${ok.stderr}`,
);
const ko = run([join(FIXTURES, 'mermaid-broken.md')], HERE);
check(
  'C2 broken fixture fails (exit 1, FAIL names mermaid-broken.md:7, parse error shown)',
  ko.status === 1 && /^FAIL .*mermaid-broken\.md:7 /m.test(ko.stdout) && /Parse error/.test(ko.stdout),
  `  exit ${ko.status}\n${ko.stdout}${ko.stderr}`,
);

console.log(`\nvalidate-mermaid self-test: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
