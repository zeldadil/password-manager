#!/usr/bin/env node
/**
 * validate-docs.hygiene.selftest.mjs — DOC-001e.3 (t_530614fe) non-vacuity proof for the `policy-hygiene` check of
 * scripts/qa/validate-docs.mjs, as CI runs it: `--checks=policy-hygiene --all-md --include-evidence`.
 *
 * Each case builds a throwaway git repository in the OS temp dir, writes synthetic Markdown (and, for some cases,
 * an exceptions file), commits it, runs the validator there as a SUBPROCESS and asserts the exit code and output.
 *   A. content that must pass (exit 0): reserved names (RFC 2606 / RFC 6761), allowlisted reference sites
 *   B. content that must fail (exit 1): non-reserved e-mail, non-reserved domain, lookalikes, secret shapes
 *   C. the exceptions list: exact (file, kind, value) match only, stale entries warned, bad entries rejected (exit 2)
 *   D. file selection: tests/evidence/** only with --include-evidence; untracked files ignored; option checks
 *
 * Synthetic data only. Non-reserved names below use the undelegated `.zz` TLD (no registry, cannot resolve) or
 * an obviously invented label; secret-shaped strings are assembled at run time so that no token-shaped literal
 * exists in this file. Nothing is fetched.
 * Exit 0 = all cases pass · exit 1 = at least one case failed (printed with detail).
 * Usage: node scripts/qa/validate-docs.hygiene.selftest.mjs [--verbose]
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const VALIDATOR = join(HERE, 'validate-docs.mjs');
const VERBOSE = process.argv.includes('--verbose');
const EXC = 'scripts/qa/validate-docs.hygiene-exceptions.json';
const CI_ARGS = ['--checks=policy-hygiene', '--all-md', '--include-evidence'];

// Secret-shaped strings, built at run time (no literal token in this file).
const FAKE_GH_TOKEN = ['gh', 'p_', 'Zz9'.repeat(12)].join('');
const FAKE_GH_TOKEN_2 = ['gh', 'o_', 'Yy8'.repeat(12)].join('');
const FAKE_KEY_BLOCK = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ');
const NON_RESERVED_EMAIL = ['jane.roe', '@', 'acme-selftest.zz'].join('');

const A = [
  ['e-mail on .test', 'Contact user-a@example.test for access.'],
  ['URL on .test', 'Open https://app.example.test/login in the browser.'],
  ['.invalid, .example and .localhost', 'See https://a.invalid, https://b.example and https://c.localhost/x.'],
  ['localhost and loopback', 'The API listens on http://localhost:3000 and http://127.0.0.1:3000.'],
  ['allowlisted reference site', 'Read https://github.com/ and https://w3.org/TR/ and nodejs.org.'],
  ['anti-pattern line is exempt from domain/e-mail matching', `Never use a real address such as ${NON_RESERVED_EMAIL}.`],
  ['anti-pattern line may name example.com', 'Do not use example.com in fixtures; write example.test.'],
];

const B = [
  ['e-mail on a non-reserved domain', `Ask ${NON_RESERVED_EMAIL} for a key.`, /line 1: non-reserved email domain "jane\.roe@acme-selftest\.zz"/],
  ['URL on a non-reserved domain', 'See https://docs.acme-selftest.zz/start.', /non-reserved \/ non-allowlisted domain "docs\.acme-selftest\.zz"/],
  ['bare non-reserved .net host', 'Mirror at acme-selftest-7f3a.net today.', /domain "acme-selftest-7f3a\.net"/],
  ['example.com is refused (project rule: use example.test)', 'Open https://vault.example.com/login.', /domain "vault\.example\.com"/],
  ['e-mail on example.com is refused', 'Write to ops@example.com.', /non-reserved email domain "ops@example\.com"/],
  ['lookalike: label ending in "test"', 'Host mytest.com is not reserved.', /domain "mytest\.com"/],
  ['lookalike: reserved name as a left label', 'See https://example.test.acme-selftest.zz/x.', /domain "example\.test\.acme-selftest\.zz"/],
  ['lookalike: allowlisted name as a left label', 'See https://github.com.acme-selftest.zz/x.', /domain "github\.com\.acme-selftest\.zz"/],
  ['allowlist is exact: a subdomain of an allowlisted site is not covered', 'See https://docs.github.com/x.', /domain "docs\.github\.com"/],
  ['GitHub-token shape', `Token: ${FAKE_GH_TOKEN}`, /secret-shaped material \(GitHub token\)/],
  ['private key block', FAKE_KEY_BLOCK, /secret-shaped material \(private key block\)/],
  ['anti-pattern hint does not exempt a secret shape', `Never use ${FAKE_GH_TOKEN}`, /secret-shaped material \(GitHub token\)/],
  ['finding on line 3 reports line 3', `# T\n\nMail ${NON_RESERVED_EMAIL}`, /line 3: non-reserved email domain/],
];

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
}

function withRepo(files, untracked, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'vdh-selftest-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  try {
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
    fn(repo);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function run(repo, args = CI_ARGS) {
  const r = spawnSync(process.execPath, [VALIDATOR, ...args], { cwd: repo, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const exc = (...entries) => JSON.stringify({ exceptions: entries }, null, 2);
const REASON = 'Synthetic self-test entry: citation of a reference page, not example data.';

let pass = 0;
const failures = [];
function check(label, cond, detail) {
  if (cond) {
    pass += 1;
    if (VERBOSE) console.log(`PASS  ${label}`);
  } else failures.push(`FAIL  ${label}\n${detail}`);
}

// A. must pass
for (const [label, body] of A) {
  withRepo({ 'README.md': `${body}\n` }, {}, (repo) => {
    const r = run(repo);
    check(`A ${label}`, r.status === 0 && /RESULT: PASS/.test(r.out), r.out);
  });
}

// B. must fail
for (const [label, body, expected] of B) {
  withRepo({ 'README.md': `${body}\n` }, {}, (repo) => {
    const r = run(repo);
    check(`B ${label}`, r.status === 1 && /ERROR \[README\.md\] policy-hygiene:/.test(r.out) && expected.test(r.out), r.out);
  });
}

// C. exceptions list
const SITE = 'See https://docs.acme-selftest.zz/start.\n';
withRepo({ 'README.md': SITE, [EXC]: exc({ file: 'README.md', kind: 'domain', value: 'docs.acme-selftest.zz', reason: REASON }) }, {}, (repo) => {
  const r = run(repo);
  check('C exact (file, kind, value) entry waives the finding', r.status === 0 && /1 finding\(s\) waived by .*domain "docs\.acme-selftest\.zz"/.test(r.out), r.out);
});
withRepo({ 'README.md': SITE, [EXC]: exc({ file: 'README.md', kind: 'domain', value: 'DOCS.Acme-Selftest.ZZ', reason: REASON }) }, {}, (repo) => {
  const r = run(repo);
  check('C domain values compare case-insensitively', r.status === 0, r.out);
});
withRepo({ 'README.md': SITE, 'docs/other.md': SITE, [EXC]: exc({ file: 'README.md', kind: 'domain', value: 'docs.acme-selftest.zz', reason: REASON }) }, {}, (repo) => {
  const r = run(repo);
  check('C entry is scoped to its file: same value elsewhere still fails',
    r.status === 1 && /ERROR \[docs\/other\.md\] policy-hygiene/.test(r.out) && !/ERROR \[README\.md\]/.test(r.out), r.out);
});
withRepo({ 'README.md': SITE, [EXC]: exc({ file: 'README.md', kind: 'email', value: 'docs.acme-selftest.zz', reason: REASON }) }, {}, (repo) => {
  const r = run(repo);
  check('C kind must match (an email entry does not waive a domain)', r.status === 1, r.out);
});
withRepo({ 'README.md': SITE, [EXC]: exc({ file: 'README.md', kind: 'domain', value: 'acme-selftest.zz', reason: REASON }) }, {}, (repo) => {
  const r = run(repo);
  check('C value must match exactly (a parent domain does not waive a subdomain)', r.status === 1, r.out);
});
withRepo({ 'README.md': `Ask ${NON_RESERVED_EMAIL}.\n`, [EXC]: exc({ file: 'README.md', kind: 'email', value: NON_RESERVED_EMAIL, reason: REASON }) }, {}, (repo) => {
  const r = run(repo);
  check('C email entry waives that address', r.status === 0, r.out);
});
withRepo({ 'README.md': `Token: ${FAKE_GH_TOKEN}\n`, [EXC]: exc({ file: 'README.md', kind: 'secret', value: FAKE_GH_TOKEN, reason: REASON }) }, {}, (repo) => {
  const r = run(repo);
  check('C secret entry waives it and the value is never printed',
    r.status === 0 && /secret \(GitHub token\)/.test(r.out) && !r.out.includes(FAKE_GH_TOKEN), r.out);
});
withRepo({ 'README.md': `Tokens: ${FAKE_GH_TOKEN} ${FAKE_GH_TOKEN_2}\n`, [EXC]: exc({ file: 'README.md', kind: 'secret', value: FAKE_GH_TOKEN, reason: REASON }) }, {}, (repo) => {
  const r = run(repo);
  check('C a waived secret does not hide a second value of the same shape on the same line',
    r.status === 1 && /line 1: secret-shaped material \(GitHub token\)/.test(r.out)
      && !r.out.includes(FAKE_GH_TOKEN) && !r.out.includes(FAKE_GH_TOKEN_2), r.out);
});
withRepo({ 'README.md': 'ok\n', [EXC]: exc({ file: 'README.md', kind: 'domain', value: 'docs.acme-selftest.zz', reason: REASON }) }, {}, (repo) => {
  const r = run(repo);
  check('C stale entry (waives nothing) is a warning, not a failure',
    r.status === 0 && /WARN {2}policy-hygiene: stale entry .*\(waives nothing\): README\.md domain/.test(r.out), r.out);
});
withRepo({ 'README.md': 'ok\n', [EXC]: exc({ file: 'docs/removed.md', kind: 'domain', value: 'docs.acme-selftest.zz', reason: REASON }) }, {}, (repo) => {
  const r = run(repo);
  check('C entry for a missing file is reported', r.status === 0 && /stale entry .*\(file not found\): docs\/removed\.md/.test(r.out), r.out);
});
const BAD = [
  ['missing reason', exc({ file: 'README.md', kind: 'domain', value: 'x.zz' }), /exceptions\[0\]\.reason must be a non-empty string/],
  ['too-short reason', exc({ file: 'README.md', kind: 'domain', value: 'x.zz', reason: 'fp' }), /reason is too short/],
  ['unknown kind', exc({ file: 'README.md', kind: 'url', value: 'x.zz', reason: REASON }), /kind must be one of domain, email, secret/],
  ['absolute file path', exc({ file: '/README.md', kind: 'domain', value: 'x.zz', reason: REASON }), /repo-relative POSIX path/],
  ['invalid JSON', '{ "exceptions": [', /not valid JSON/],
  ['no exceptions array', '{ "list": [] }', /top-level "exceptions" array is missing/],
];
for (const [label, content, expected] of BAD) {
  withRepo({ 'README.md': 'ok\n', [EXC]: content }, {}, (repo) => {
    const r = run(repo);
    check(`C bad exceptions file (${label}) exits 2`, r.status === 2 && expected.test(r.out), r.out);
  });
}

// D. file selection and options
const EVIDENCE = { 'README.md': 'ok\n', 'tests/evidence/t_x/README.md': `Raw log: ${NON_RESERVED_EMAIL}\n` };
withRepo(EVIDENCE, {}, (repo) => {
  const r = run(repo);
  check('D --include-evidence checks tests/evidence/**', r.status === 1 && /ERROR \[tests\/evidence\/t_x\/README\.md\]/.test(r.out), r.out);
  const r2 = run(repo, ['--checks=policy-hygiene', '--all-md']);
  check('D without --include-evidence, tests/evidence/** is skipped', r2.status === 0 && !/tests\/evidence/.test(r2.out), r2.out);
  const r3 = run(repo, ['--checks=policy-hygiene', '--include-evidence', 'README.md']);
  check('D --include-evidence without --all-md exits 2', r3.status === 2 && /only applies together with --all-md/.test(r3.out), r3.out);
});
withRepo({ 'README.md': 'ok\n' }, { 'scratch.md': `Mail ${NON_RESERVED_EMAIL}\n` }, (repo) => {
  const r = run(repo);
  check('D untracked Markdown is not checked', r.status === 0 && !/scratch\.md/.test(r.out), r.out);
});
withRepo({ 'README.md': 'ok\n', 'docs/deep/nested/n.md': `Mail ${NON_RESERVED_EMAIL}\n` }, {}, (repo) => {
  const r = run(repo);
  check('D every tracked .md is checked, at any depth', r.status === 1 && /ERROR \[docs\/deep\/nested\/n\.md\]/.test(r.out), r.out);
});
withRepo({ 'README.md': 'ok\n' }, {}, (repo) => {
  const r = run(repo);
  check('D no exceptions file is fine', r.status === 0 && !/WARN/.test(r.out), r.out);
});

for (const f of failures) console.log(f);
const total = pass + failures.length;
console.log(`validate-docs hygiene selftest: ${pass}/${total} passed`);
process.exit(failures.length ? 1 : 0);
