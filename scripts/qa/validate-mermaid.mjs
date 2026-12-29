#!/usr/bin/env node
/**
 * scripts/qa/validate-mermaid.mjs — DOC-001e.4 (t_b99a4111): every Mermaid diagram of the repository must render.
 *
 * What it does
 *   1. Finds the Markdown files to check:
 *        - no file argument: every `*.md` tracked by git, except `tests/evidence/**` (raw run outputs stored
 *          verbatim) and `scripts/qa/fixtures/**` (self-test fixtures, some broken on purpose);
 *        - file arguments: exactly those files (used by the self-test and for a local run on one file).
 *   2. Extracts every fenced code block whose info string starts with `mermaid` (``` or ~~~ fences, CommonMark
 *      rules: a fence inside another fenced block is content, not a diagram).
 *   3. Renders each block to SVG with the real Mermaid engine, through mermaid-cli (`mmdc`, headless Chromium).
 *      A block passes only if mmdc exits 0 AND writes a non-empty SVG. A regular expression is not enough:
 *      only the Mermaid parser knows whether a diagram parses.
 *
 * Pinned versions (a newer Mermaid can reject a diagram that parsed before, and turn CI red with no doc change):
 *   @mermaid-js/mermaid-cli 12.2.0 · mermaid 12.4.1 · puppeteer 25.19.0
 *   All three are passed to one `npx -p ... -p ... -p ...` call, so npm installs them side by side and
 *   mermaid-cli uses the pinned `mermaid` (its own range `^12.2.0` is satisfied by it) and the pinned `puppeteer`
 *   (a peer dependency). Puppeteer downloads its own pinned Chromium build on first install (cached by npm).
 *
 * Chromium sandbox: mmdc is started with `--no-sandbox`. Ubuntu 23.10+ (GitHub `ubuntu-latest` is 24.04) blocks
 * unprivileged user namespaces through AppArmor, so the Chromium sandbox cannot start there. The input is
 * repository-tracked Markdown only, never remote content.
 *
 * Usage
 *   node scripts/qa/validate-mermaid.mjs                 # all tracked .md (see exclusions above)
 *   node scripts/qa/validate-mermaid.mjs README.md       # only the files given
 *   node scripts/qa/validate-mermaid.mjs --list          # print the blocks found, render nothing
 *
 * Environment
 *   MMDC  optional path to an already installed `mmdc` binary (local runs). The CI does not set it: it uses the
 *         pinned npx call above.
 *
 * Exit codes: 0 = every block rendered · 1 = at least one block failed (or an unclosed mermaid fence) ·
 *             2 = bad option, file not found, or mmdc could not be started at all.
 */

import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const PINNED = {
  cli: '@mermaid-js/mermaid-cli@12.2.0',
  mermaid: 'mermaid@12.4.1',
  puppeteer: 'puppeteer@25.19.0',
};

const EXCLUDED = [/^tests\/evidence\//, /^scripts\/qa\/fixtures\//];

/**
 * Extract the Mermaid blocks of one Markdown text.
 * Returns { blocks: [{ line, code }], unclosed: [line] } — `line` is the 1-based line of the opening fence.
 */
export function extractMermaidBlocks(text) {
  const lines = text.split(/\r?\n/);
  const blocks = [];
  const unclosed = [];
  let fence = null; // { char, len, mermaid, line, body: [] }
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i];
    if (!fence) {
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(ln);
      if (!open) continue;
      const marker = open[1];
      const info = open[2].trim();
      // CommonMark: a backtick fence's info string may not contain a backtick.
      if (marker[0] === '`' && info.includes('`')) continue;
      const lang = info.split(/\s+/)[0].toLowerCase();
      fence = { char: marker[0], len: marker.length, mermaid: lang === 'mermaid', line: i + 1, body: [] };
      continue;
    }
    const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(ln);
    if (close && close[1][0] === fence.char && close[1].length >= fence.len) {
      if (fence.mermaid) blocks.push({ line: fence.line, code: fence.body.join('\n') });
      fence = null;
      continue;
    }
    fence.body.push(ln);
  }
  if (fence && fence.mermaid) unclosed.push(fence.line);
  return { blocks, unclosed };
}

function trackedMarkdown(root) {
  const out = execFileSync('git', ['ls-files', '-z', '--', '*.md'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  return out
    .split('\0')
    .filter((p) => p && !EXCLUDED.some((re) => re.test(p)))
    .sort();
}

function mmdcCommand() {
  if (process.env.MMDC) return { cmd: process.env.MMDC, pre: [] };
  return {
    cmd: process.platform === 'win32' ? 'npx.cmd' : 'npx',
    pre: ['--yes', '-p', PINNED.cli, '-p', PINNED.mermaid, '-p', PINNED.puppeteer, '--', 'mmdc'],
  };
}

function main() {
  const args = process.argv.slice(2);
  let listOnly = false;
  const files = [];
  for (const a of args) {
    if (a === '--list') listOnly = true;
    else if (a.startsWith('--')) {
      console.error(`validate-mermaid: unknown option ${a}`);
      process.exit(2);
    } else files.push(a);
  }

  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  let targets;
  if (files.length) {
    targets = files;
    for (const f of targets) {
      if (!existsSync(f) || !statSync(f).isFile()) {
        console.error(`validate-mermaid: file not found: ${f}`);
        process.exit(2);
      }
    }
  } else {
    targets = trackedMarkdown(root).map((p) => path.join(root, p));
  }

  const found = [];
  let failures = 0;
  for (const abs of targets) {
    const rel = path.relative(process.cwd(), abs) || abs;
    const { blocks, unclosed } = extractMermaidBlocks(readFileSync(abs, 'utf8'));
    for (const l of unclosed) {
      console.log(`FAIL ${rel}:${l} — mermaid fence is never closed`);
      failures += 1;
    }
    for (const b of blocks) found.push({ rel, ...b });
  }

  console.log(`validate-mermaid: ${targets.length} Markdown file(s) scanned, ${found.length} mermaid block(s) found`);
  console.log(`engine: ${PINNED.cli} + ${PINNED.mermaid} + ${PINNED.puppeteer}${process.env.MMDC ? ` (MMDC=${process.env.MMDC})` : ''}`);
  if (listOnly) {
    for (const b of found) console.log(`BLOCK ${b.rel}:${b.line} (${b.code.split('\n').length} lines)`);
    process.exit(failures ? 1 : 0);
  }

  const work = mkdtempSync(path.join(tmpdir(), 'validate-mermaid-'));
  try {
    const puppeteerCfg = path.join(work, 'puppeteer.json');
    writeFileSync(puppeteerCfg, JSON.stringify({ args: ['--no-sandbox', '--disable-setuid-sandbox'] }));
    const { cmd, pre } = mmdcCommand();
    found.forEach((b, idx) => {
      const input = path.join(work, `${idx}.mmd`);
      const output = path.join(work, `${idx}.svg`);
      writeFileSync(input, `${b.code}\n`);
      const r = spawnSync(cmd, [...pre, '-q', '-p', puppeteerCfg, '-i', input, '-o', output], {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
      });
      if (r.error) {
        console.error(`validate-mermaid: cannot start mmdc (${cmd}): ${r.error.message}`);
        process.exit(2);
      }
      const svgOk = existsSync(output) && statSync(output).size > 0 && readFileSync(output, 'utf8').includes('<svg');
      if (r.status === 0 && svgOk) {
        console.log(`ok   ${b.rel}:${b.line} — rendered (${statSync(output).size} bytes of SVG)`);
      } else {
        failures += 1;
        console.log(`FAIL ${b.rel}:${b.line} — mmdc exit ${r.status}${svgOk ? '' : ', no SVG written'}`);
        // The Mermaid parse error is on the first lines; the rest is a puppeteer stack trace.
        const detail = `${r.stderr || ''}${r.stdout || ''}`.trim().split('\n').slice(0, 6);
        for (const d of detail) console.log(`     | ${d}`);
      }
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  if (failures) {
    console.log(`validate-mermaid: ${failures} failure(s)`);
    process.exit(1);
  }
  console.log(`validate-mermaid: all ${found.length} mermaid block(s) rendered`);
}

// Run only when executed directly; the self-test imports extractMermaidBlocks() without running main().
if (process.argv[1] && path.basename(process.argv[1]) === 'validate-mermaid.mjs') main();
