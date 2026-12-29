#!/usr/bin/env node
/**
 * validate-docs.links.selftest.mjs — DOC-001e.2 (t_e4a349d2) non-vacuity proof for the `links` check of
 * scripts/qa/validate-docs.mjs (`--checks=links --all-md`).
 *
 * Each case builds a throwaway git repository in the OS temp dir, writes synthetic Markdown files, commits
 * them, runs the validator there as a SUBPROCESS and asserts the exit code and the reported finding.
 *   A. links that must resolve (exit 0)
 *   B. links that must be reported as broken (exit 1, finding names the line and the link)
 *   C. file selection: tests/evidence/** and untracked files are not checked; options are validated
 *
 * No network: every external URL below uses a reserved name (RFC 2606) and is only parsed, never fetched.
 * Exit 0 = all cases pass · exit 1 = at least one case failed (printed with detail).
 * Usage: node scripts/qa/validate-docs.links.selftest.mjs [--verbose]
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const VALIDATOR = join(HERE, 'validate-docs.mjs');
const VERBOSE = process.argv.includes('--verbose');

// Shared target file for cross-file anchors.
const GUIDE = [
  '# Guide',
  '',
  '## 7.3 Web UI + API in local dev (Vite dev proxy)',
  '',
  '## Planned / not yet available',
  '',
  '## `pnpm` *setup* and __config__',
  '',
  '## Branch `feature/<task-id>` per card',
  '',
  '## Notes',
  '',
  '## Notes',
  '',
  'Setext heading',
  '--------------',
  '',
  '<a id="custom-anchor"></a>',
  '',
  '```text',
  '## not a heading (inside a fence)',
  '```',
  '',
].join('\n');

const base = () => ({
  'docs/guide.md': GUIDE,
  'docs/sub/page.md': '# Page\n',
  'docs/data file.md': '# Data\n',
  'scripts/tool.mjs': '// synthetic\n',
});

const A = [
  ['relative file link', 'See [guide](docs/guide.md).'],
  ['parent-relative link from a subdirectory', null, { 'docs/sub/x.md': 'Back to [guide](../guide.md).' }],
  ['directory link', 'See [docs](docs/) and [sub](docs/sub).'],
  ['root-relative link (GitHub resolves / to the repo root)', null, { 'docs/sub/y.md': 'See [t](/scripts/tool.mjs).' }],
  ['same-file anchor', '# Top\n\n## Quick start\n\nSee [qs](#quick-start).'],
  ['cross-file anchor with dots, plus and parentheses', 'See [p](docs/guide.md#73-web-ui--api-in-local-dev-vite-dev-proxy).'],
  ['cross-file anchor with a slash', 'See [p](docs/guide.md#planned--not-yet-available).'],
  ['anchor of a heading with code and emphasis', 'See [p](docs/guide.md#pnpm-setup-and-config).'],
  ['a <tag> inside a heading code span is text', 'See [p](docs/guide.md#branch-featuretask-id-per-card).'],
  ['duplicate heading gets -1', 'See [a](docs/guide.md#notes) and [b](docs/guide.md#notes-1).'],
  ['setext heading anchor', 'See [s](docs/guide.md#setext-heading).'],
  ['explicit HTML id anchor', 'See [c](docs/guide.md#custom-anchor).'],
  ['angle-bracket destination with a space', 'See [d](<docs/data file.md>).'],
  ['percent-encoded space', 'See [d](docs/data%20file.md).'],
  ['link with a title', 'See [g](docs/guide.md "The guide").'],
  ['image', '![logo](docs/sub/page.md)'],
  ['reference definition', 'See [g][ref].\n\n[ref]: docs/guide.md#notes'],
  ['external links are skipped, never fetched', 'See [e](https://docs.example.test/x#y), [m](mailto:someone@example.test), [p](//cdn.example.test/a).'],
  ['link inside a fenced block is ignored', '```md\n[broken](nope.md)\n```'],
  ['link inside inline code is ignored', 'Write `[broken](nope.md)` like this.'],
  ['line fragment on a non-Markdown file is not an anchor', 'See [t](scripts/tool.mjs#L1).'],
  ['heading inside a fence is not an anchor, but the file still resolves', 'See [g](docs/guide.md).'],
];

const B = [
  ['missing file', 'See [x](docs/missing.md).', /line 1: "docs\/missing\.md" \(no such file or directory/],
  ['missing same-file anchor', '# Top\n\nSee [x](#nowhere).', /line 3: "#nowhere" \(no heading or anchor "#nowhere"/],
  ['missing cross-file anchor', 'See [x](docs/guide.md#nope).', /"docs\/guide\.md#nope" \(no heading or anchor "#nope" in docs\/guide\.md/],
  ['heading inside a fence is not an anchor', 'See [x](docs/guide.md#not-a-heading-inside-a-fence).', /no heading or anchor/],
  ['wrong duplicate suffix', 'See [x](docs/guide.md#notes-2).', /no heading or anchor "#notes-2"/],
  ['link that leaves the repository', 'See [x](../outside.md).', /points outside the repository/],
  ['broken image', '![x](img/none.png)', /"img\/none\.png" \(no such file/],
  ['broken reference definition', 'See [x][r].\n\n[r]: docs/gone.md', /line 3: "docs\/gone\.md"/],
  ['broken link next to a valid one on the same line', 'See [ok](docs/guide.md) and [ko](docs/guid.md).', /"docs\/guid\.md"/],
  ['malformed percent-encoding', 'See [x](docs/%E0%A4%A.md).', /malformed percent-encoding/],
];

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
}

function makeRepo(files, untracked = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'vdl-selftest-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q');
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), content);
  }
  git(repo, 'add', '-A');
  git(repo, '-c', 'user.name=selftest', '-c', 'user.email=selftest@example.test', 'commit', '-q', '-m', 'fixture');
  for (const [rel, content] of Object.entries(untracked)) {
    mkdirSync(dirname(join(repo, rel)), { recursive: true });
    writeFileSync(join(repo, rel), content);
  }
  return { dir, repo };
}

function run(repo, args = ['--checks=links', '--all-md']) {
  const r = spawnSync(process.execPath, [VALIDATOR, ...args], { cwd: repo, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

let pass = 0;
const failures = [];
function check(label, cond, detail) {
  if (cond) {
    pass += 1;
    if (VERBOSE) console.log(`PASS  ${label}`);
  } else failures.push(`FAIL  ${label}\n${detail}`);
}

function withRepo(files, untracked, fn) {
  const { dir, repo } = makeRepo(files, untracked);
  try {
    fn(repo);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const [label, body, extra] of A) {
  const files = { ...base(), ...(extra || {}) };
  if (body !== null) files['README.md'] = `${body}\n`;
  withRepo(files, {}, (repo) => {
    const r = run(repo);
    check(`A ${label}`, r.status === 0 && /RESULT: PASS/.test(r.out), r.out);
  });
}

for (const [label, body, expected] of B) {
  withRepo({ ...base(), 'README.md': `${body}\n` }, {}, (repo) => {
    const r = run(repo);
    check(`B ${label}`, r.status === 1 && /ERROR \[README\.md\] links:/.test(r.out) && expected.test(r.out), r.out);
  });
}

// C. file selection and option handling
withRepo({ ...base(), 'tests/evidence/t_x/README.md': 'Raw log: [x](gone.md)\n', 'README.md': 'ok\n' }, {}, (repo) => {
  const r = run(repo);
  check('C tests/evidence/** is not checked', r.status === 0 && !/tests\/evidence/.test(r.out), r.out);
});
withRepo({ ...base(), 'apps/tests/evidence/t_y/notes.md': '[x](gone.md)\n' }, {}, (repo) => {
  const r = run(repo);
  check('C nested tests/evidence/** is not checked', r.status === 0, r.out);
});
withRepo({ ...base(), 'README.md': 'ok\n' }, { 'scratch.md': '[x](gone.md)\n' }, (repo) => {
  const r = run(repo);
  check('C untracked Markdown is not checked', r.status === 0 && !/scratch\.md/.test(r.out), r.out);
});
withRepo({ ...base(), 'docs/deep/nested/n.md': '[x](../../nope.md)\n' }, {}, (repo) => {
  const r = run(repo);
  check('C every tracked .md is checked, at any depth', r.status === 1 && /\[docs\/deep\/nested\/n\.md\] links:/.test(r.out), r.out);
});
withRepo({ ...base(), 'README.md': 'ok\n' }, {}, (repo) => {
  const r = run(repo, ['--checks=links,bogus', '--all-md']);
  check('C unknown check name exits 2', r.status === 2 && /unknown or empty --checks value: bogus/.test(r.out), r.out);
  const r2 = run(repo, ['--all-md', '--bogus']);
  check('C unknown option exits 2', r2.status === 2 && /unknown option: --bogus/.test(r2.out), r2.out);
  const r3 = run(repo, ['--checks=links', 'docs/guide.md']);
  check('C explicit file argument without --all-md', r3.status === 0 && /\[docs\/guide\.md\] links:/.test(r3.out), r3.out);
});

for (const f of failures) console.log(f);
const total = pass + failures.length;
console.log(`validate-docs links selftest: ${pass}/${total} passed`);
process.exit(failures.length ? 1 : 0);
