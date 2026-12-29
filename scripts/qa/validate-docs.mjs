#!/usr/bin/env node
/**
 * scripts/qa/validate-docs.mjs — document validator for the Secure Password Manager repo.
 *
 * Purpose (TEST_STRATEGY.md §14, test type `doc-validation`):
 *   A QA verdict for a documentation card must be backed by a mechanical check, not prose.
 *   This script validates one or more markdown documents against the strategy's requirements.
 *
 * Checks
 *   1. completeness  — every topic required by the card is present in the document
 *   2. references    — every concrete repo file referenced exists; planned layout paths are reported, not failed
 *   3. board-alignment — the doc's test-type vocabulary covers every `Test Types:` label used in backlog.md
 *   4. policy-hygiene  — no real-looking secret material, non-reserved domains, or PII in the doc itself
 *   5. traceability  — SEC-001 absolute rules AR-1..AR-6 are each referenced
 *   6. links         — (opt-in, DOC-001e.2) every *relative* Markdown link and image resolves to a file or
 *                      directory in the working tree, and every `#fragment` matches a heading (GitHub slug) or an
 *                      explicit `id`/`name` anchor of the target Markdown file. Offline: URLs with a scheme
 *                      (https:, mailto:, ...) and protocol-relative `//host` links are skipped, never fetched.
 *
 * Usage
 *   node scripts/qa/validate-docs.mjs TEST_STRATEGY.md [more.md ...]
 *   node scripts/qa/validate-docs.mjs            # defaults to TEST_STRATEGY.md
 *   node scripts/qa/validate-docs.mjs --checks=links --all-md
 *   node scripts/qa/validate-docs.mjs --checks=policy-hygiene --all-md --include-evidence
 *
 * Options
 *   --checks=a,b,...    run only the named checks: completeness, references, board-alignment, policy-hygiene,
 *                       traceability, links. Default: the first five (the TEST_STRATEGY.md verdict, unchanged).
 *   --all-md            targets = every `*.md` file tracked by git, except `tests/evidence/**` (raw run outputs
 *                       stored verbatim). Explicit file arguments are added to that set.
 *   --include-evidence  with --all-md, keep `tests/evidence/**` in the set (DOC-001e.3: the hygiene check covers
 *                       every tracked `.md`, evidence included, because raw logs are where real data leaks).
 *
 * Exit codes: 0 = all checks passed (warnings allowed), 1 = at least one hard error, 2 = bad option or a bad
 * exceptions file.
 *
 * Hygiene skip rule: a line containing one of FORBIDDEN_HINTS is treated as documentation *about* an anti-pattern
 * (e.g. the "Forbidden" table in TEST_STRATEGY.md §7) and is exempt from domain/PII matching. Secret-shaped
 * material (keys, tokens) is never exempt from that rule.
 *
 * Hygiene reserved names (docs/process/synthetic-examples-policy.md): only the RFC 2606 / RFC 6761 TLDs `.test`,
 * `.example`, `.invalid`, `.localhost`. The RFC 2606 §3 names `example.com/.net/.org` are deliberately NOT accepted
 * (docs/process/lessons-learned.md §8: they are registered and resolve; use `example.test`).
 *
 * Hygiene exceptions (DOC-001e.3): scripts/qa/validate-docs.hygiene-exceptions.json lists known false positives.
 * Each entry names one file, one finding kind (domain | email | secret) and the exact matched value, with a
 * written reason. A finding is waived only when all three match. An entry that waives nothing is reported as a
 * warning (stale entry) so the list does not rot.
 */

import { readFileSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

// ---------------------------------------------------------------- required topics (check 1)
// slug -> [regex alternatives that satisfy the topic]
const REQUIRED_TOPICS = {
  'unit tests': [/\bunit\b/i],
  'integration tests': [/\bintegration\b/i],
  'security tests': [/\bsecurity\b/i],
  'e2e tests': [/\bend-to-end\b|\bE2E\b/],
  'exploratory tests': [/\bexploratory\b/i],
  'regression tests': [/\bregression\b/i],
  'tools': [/\btools?\b/i],
  'coverage targets': [/\bcoverage\b[\s\S]{0,40}\btarget/i, /\btarget[s]?\b[\s\S]{0,40}\bcoverage\b/i, /coverage\s+targets/i],
  'negative test requirements': [/negative\s+test/i],
  'synthetic data policy': [/synthetic\s+data/i],
};

// ---------------------------------------------------------------- path reference patterns (check 2)
const PATH_PATTERNS = [
  /`([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.*-]+)+)`/g, // backticked paths
  /`([A-Z][A-Za-z0-9_.-]*\.(?:md|json|ya?ml|ts|tsx))`/g, // backticked file names
];
// Files that must exist for the document's claims to hold.
const MUST_EXIST_SUFFIXES = ['.md', '.yaml', '.yml', '.json', '.mjs', '.cjs'];
const MUST_EXIST_ROOTS = ['architecture/', 'scripts/', 'docs/'];
// Target-layout prefixes defined by ADR-002 but not yet committed: reported as planned paths.
const PLANNED_PREFIXES = ['tests/', 'apps/', 'packages/', '.github/'];

// ---------------------------------------------------------------- hygiene (check 4)
const SECRET_SHAPES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key block'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key id'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/, 'GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/, 'GitHub PAT'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, 'Slack token'],
  [/\bsk-[A-Za-z0-9]{20,}\b/, 'OpenAI-style API key'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/, 'JWT'],
  [/\b(?:api[_-]?key|secret|passwd|password|token)\s*[:=]\s*["'][^"']{12,}["']/i, 'inline credential assignment'],
];
const RESERVED_TLDS = ['.test', '.invalid', '.example', '.localhost', 'localhost'];
const DOMAIN_RE = /\bhttps?:\/\/([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b|\b([A-Za-z0-9-]+\.(?:com|net|org))\b/g;
const ALLOWED_DOC_DOMAINS = new Set([
  'github.com', 'githubusercontent.com', 'owasp.org', 'nist.gov', 'rfc-editor.org', 'ietf.org',
  'mozilla.org', 'npmjs.com', 'nodejs.org', 'typescriptlang.org', 'playwright.dev', 'vitest.dev',
  'stackoverflow.com', 'w3.org',
]);
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
const FORBIDDEN_HINTS = /forbidden|never use|not allowed|anti-pattern|must not|do not use/i;

// ---------------------------------------------------------------- traceability (check 5)
const REQUIRED_RULES = ['AR-1', 'AR-2', 'AR-3', 'AR-4', 'AR-5', 'AR-6'];

// ---------------------------------------------------------------- helpers
const errors = [];
const warnings = [];
const info = [];

function repoRoot() {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  } catch {
    return process.cwd();
  }
}

// Basenames of every file tracked by git, so a document may cite "ADR-004-api-contract.yaml"
// without the full path and still have the reference verified.
let TRACKED_BASENAMES = null;
function trackedBasenames() {
  if (TRACKED_BASENAMES) return TRACKED_BASENAMES;
  TRACKED_BASENAMES = new Set();
  try {
    const out = execFileSync('git', ['ls-files'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    for (const line of out.split('\n')) {
      const base = path.basename(line.trim());
      if (base) TRACKED_BASENAMES.add(base);
    }
  } catch {
    /* not a git repo — fall back to path-only checks */
  }
  return TRACKED_BASENAMES;
}

function isPlanned(p) {
  return PLANNED_PREFIXES.some((prefix) => p.startsWith(prefix));
}

function looksLikePath(token) {
  if (token.includes('*')) return false; // globs are described, not asserted
  if (/^https?:/.test(token)) return false;
  if (token.startsWith('node:')) return false;
  return /\.[A-Za-z0-9]{1,5}$/.test(token) || token.includes('/');
}

function extractPaths(text) {
  const found = new Set();
  for (const re of PATH_PATTERNS) {
    for (const match of text.matchAll(re)) {
      const token = match[1].trim();
      if (looksLikePath(token)) found.add(token);
    }
  }
  return found;
}

function checkCompleteness(name, text) {
  const missing = [];
  for (const [topic, regexes] of Object.entries(REQUIRED_TOPICS)) {
    if (!regexes.some((re) => re.test(text))) missing.push(topic);
  }
  if (missing.length) errors.push(`[${name}] completeness: missing required topic(s): ${missing.join(', ')}`);
  else info.push(`[${name}] completeness: all ${Object.keys(REQUIRED_TOPICS).length} required topics present`);
}

function checkReferences(name, text, root) {
  const refs = extractPaths(text);
  const missingHard = [];
  const planned = [];
  const ok = [];
  for (const ref of [...refs].sort()) {
    const abs = path.join(root, ref);
    if (existsSync(abs)) ok.push(ref);
    else if (!ref.includes('/') && trackedBasenames().has(ref)) ok.push(ref);
    else if (isPlanned(ref)) planned.push(ref);
    else if (MUST_EXIST_ROOTS.some((r) => ref.startsWith(r)) || MUST_EXIST_SUFFIXES.some((s) => ref.endsWith(s))) {
      missingHard.push(ref);
    } else planned.push(ref);
  }
  if (missingHard.length) errors.push(`[${name}] references: referenced file(s) do not exist: ${missingHard.join(', ')}`);
  info.push(`[${name}] references: ${ok.length} existing path(s) verified`);
  if (planned.length) {
    info.push(`[${name}] references: ${planned.length} planned/not-yet-created path(s) (ADR-002 target layout, not a failure): ${planned.join(', ')}`);
  }
}

function checkBoardAlignment(name, text, root) {
  const backlog = path.join(root, 'architecture/kanban/backlog.md');
  if (!existsSync(backlog)) {
    warnings.push(`[${name}] board-alignment: architecture/kanban/backlog.md not found — check skipped`);
    return;
  }
  const boardTypes = new Set();
  for (const line of readFileSync(backlog, 'utf8').split('\n')) {
    const m = line.match(/^\*\*Test Types:\*\*\s*(.+)$/);
    if (!m) continue;
    for (const t of m[1].replace(/[[\]]/g, '').split(',')) {
      const v = t.trim();
      if (v) boardTypes.add(v);
    }
  }
  // vocabulary table in the strategy: lines "| `type` | level | ... |"
  const docTypes = new Set();
  for (const line of text.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').map((c) => c.trim());
    const first = cells[1] || '';
    const m = first.match(/^`([a-z0-9-]+)`$/);
    if (m) docTypes.add(m[1]);
  }
  const uncovered = [...boardTypes].filter((t) => !docTypes.has(t)).sort();
  if (uncovered.length) {
    errors.push(`[${name}] board-alignment: board Test Types not covered by the document's vocabulary: ${uncovered.join(', ')}`);
  } else {
    info.push(`[${name}] board-alignment: all ${boardTypes.size} board Test Types covered (${[...boardTypes].sort().join(', ')})`);
  }
}

// Matching rules unchanged from master: reserved = ends with a RESERVED_TLDS entry; allowlist = exact name.
const isReservedDomain = (domain) => RESERVED_TLDS.some((tld) => domain.endsWith(tld));
const isAllowedDocDomain = (domain) => ALLOWED_DOC_DOMAINS.has(domain);

// ---------------------------------------------------------------- hygiene exceptions (DOC-001e.3)
const EXCEPTIONS_FILE = 'scripts/qa/validate-docs.hygiene-exceptions.json';
const EXCEPTION_KINDS = ['domain', 'email', 'secret'];
let hygieneExceptions = null; // loaded lazily, only when policy-hygiene runs

function loadHygieneExceptions(root) {
  if (hygieneExceptions) return hygieneExceptions;
  const abs = path.join(root, EXCEPTIONS_FILE);
  hygieneExceptions = [];
  if (!existsSync(abs)) return hygieneExceptions;
  const fail = (msg) => {
    console.error(`invalid ${EXCEPTIONS_FILE}: ${msg}`);
    process.exit(2);
  };
  let data;
  try {
    data = JSON.parse(readFileSync(abs, 'utf8'));
  } catch (e) {
    fail(`not valid JSON (${e.message})`);
  }
  if (!data || !Array.isArray(data.exceptions)) fail('top-level "exceptions" array is missing');
  data.exceptions.forEach((e, i) => {
    const where = `exceptions[${i}]`;
    if (!e || typeof e !== 'object') fail(`${where} is not an object`);
    for (const key of ['file', 'kind', 'value', 'reason']) {
      if (typeof e[key] !== 'string' || !e[key].trim()) fail(`${where}.${key} must be a non-empty string`);
    }
    if (!EXCEPTION_KINDS.includes(e.kind)) fail(`${where}.kind must be one of ${EXCEPTION_KINDS.join(', ')}`);
    if (e.reason.trim().length < 20) fail(`${where}.reason is too short: say why this is a false positive`);
    if (path.isAbsolute(e.file) || e.file.includes('\\')) fail(`${where}.file must be a repo-relative POSIX path`);
    hygieneExceptions.push({ ...e, used: 0 });
  });
  return hygieneExceptions;
}

function findException(file, kind, value) {
  const v = kind === 'secret' ? value : value.toLowerCase();
  return hygieneExceptions.find((e) => e.file === file && e.kind === kind
    && (kind === 'secret' ? e.value === v : e.value.toLowerCase() === v));
}

function checkHygiene(name, text, root) {
  loadHygieneExceptions(root);
  const findings = [];
  const waived = [];
  const report = (kind, value, message, label) => {
    const ex = findException(name, kind, value);
    if (ex) {
      ex.used += 1;
      waived.push(kind === 'secret' ? `secret (${label})` : `${kind} "${value}"`); // never echo a secret value
    } else findings.push(message);
  };
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    const n = i + 1;
    for (const [re, label] of SECRET_SHAPES) {
      // Every match on the line, not only the first: a waived value must not hide a second value of
      // the same shape on the same line.
      for (const m of line.matchAll(new RegExp(re.source, `${re.flags}g`))) {
        report('secret', m[0], `line ${n}: secret-shaped material (${label})`, label);
      }
    }
    if (FORBIDDEN_HINTS.test(line)) return; // documentation about an anti-pattern
    for (const m of line.matchAll(DOMAIN_RE)) {
      const domain = (m[1] || m[2] || '').toLowerCase();
      if (!domain) continue;
      if (isAllowedDocDomain(domain)) continue;
      if (isReservedDomain(domain)) continue;
      report('domain', domain, `line ${n}: non-reserved / non-allowlisted domain "${domain}"`);
    }
    for (const m of line.matchAll(EMAIL_RE)) {
      if (isReservedDomain(m[1].toLowerCase())) continue;
      report('email', m[0], `line ${n}: non-reserved email domain "${m[0]}"`);
    }
  });
  if (findings.length) errors.push(`[${name}] policy-hygiene: ${findings.join('; ')}`);
  else info.push(`[${name}] policy-hygiene: no secret-shaped material, non-reserved domain, or PII found`);
  if (waived.length) {
    info.push(`[${name}] policy-hygiene: ${waived.length} finding(s) waived by ${EXCEPTIONS_FILE}: ${[...new Set(waived)].join(', ')}`);
  }
}

function checkTraceability(name, text) {
  const missing = REQUIRED_RULES.filter((rule) => !new RegExp(`\\b${rule}\\b`).test(text));
  if (missing.length) errors.push(`[${name}] traceability: SEC-001 rule(s) not referenced: ${missing.join(', ')}`);
  else info.push(`[${name}] traceability: all SEC-001 absolute rules ${REQUIRED_RULES.join(', ')} referenced`);
}

// ---------------------------------------------------------------- links (check 6, opt-in)
// GitHub heading slug (same rules as github-slugger): lower-case, drop punctuation except `-` and `_`,
// spaces become `-`, and a repeated slug gets `-1`, `-2`, ... in document order.
function githubSlug(text) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /g, '-');
}

// Plain text of a heading as GitHub renders it: inline code keeps its content, links keep their text,
// emphasis markers and inline HTML tags are dropped.
function headingText(raw) {
  // Code spans keep their content verbatim (a `<tag>` inside code is text); the rest loses its markup.
  return raw
    .replace(/\s+#+\s*$/, '') // closing ATX hashes
    .split(/(`+[^`]*?`+)/)
    .map((part, i) => (i % 2 ? part.replace(/^`+|`+$/g, '') : stripInline(part)))
    .join('')
    .trim();
}

function stripInline(s) {
  return s
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/!?\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\\([\\`*_{}[\]()#+\-.!|<>~])/g, '$1')
    .replace(/(\*\*|__|\*|~~)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/(^|[^\p{L}\p{N}])_(?=\S)([\s\S]*?\S)_(?![\p{L}\p{N}])/gu, '$1$2');
}

// Lines outside fenced code blocks. `text` has inline code spans blanked (links inside code are not links);
// `raw` keeps them (a heading slug includes the code text).
function proseLines(text) {
  const out = [];
  let fence = null;
  text.split('\n').forEach((line, i) => {
    const m = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !line.slice(m[0].length).trim()) fence = null;
      return;
    }
    if (m) {
      fence = m[1];
      return;
    }
    // Indented code blocks are not detected on purpose: they cannot be told apart from list continuation
    // lines without a full parser, and skipping them would hide links. The failure mode is safe: a link
    // written inside an indented block is checked like any other (possible false positive, never a hidden
    // broken link). markdownlint MD046 runs with its default style (`consistent`), so it does not forbid them.
    out.push({ n: i + 1, raw: line, text: line.replace(/(`+)[^`]*?\1/g, (s) => ' '.repeat(s.length)), blank: !line.trim() });
  });
  return out;
}

const anchorCache = new Map();
function anchorsOf(absFile) {
  if (anchorCache.has(absFile)) return anchorCache.get(absFile);
  const anchors = new Set();
  const seen = new Map();
  const lines = proseLines(readFileSync(absFile, 'utf8'));
  lines.forEach((l, idx) => {
    let raw = null;
    const atx = l.raw.match(/^ {0,3}#{1,6}(?:\s+(.*))?$/);
    if (atx) raw = atx[1] || '';
    else if (/^ {0,3}(=+|-+)\s*$/.test(l.text) && idx > 0 && !lines[idx - 1].blank) {
      const prev = lines[idx - 1].raw;
      if (!/^ {0,3}([-*+]|\d+[.)])\s|^ {0,3}#|^\s*\|/.test(prev)) raw = prev; // setext heading
    }
    if (raw !== null) {
      const base = githubSlug(headingText(raw));
      const count = seen.get(base) || 0;
      seen.set(base, count + 1);
      anchors.add(count ? `${base}-${count}` : base);
    }
    for (const m of l.text.matchAll(/<[a-z][^>]*\s(?:id|name)\s*=\s*["']([^"']+)["']/gi)) anchors.add(m[1]);
  });
  anchorCache.set(absFile, anchors);
  return anchors;
}

// [text](dest "title"), ![alt](dest), [text](<dest with spaces>) and reference definitions `[id]: dest`.
const INLINE_LINK_RE = /!?\[(?:[^\][]|\[[^\][]*\])*\]\(\s*(<[^>\n]*>|[^\s)]+(?:\([^\s)]*\)[^\s)]*)*)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g;
const REF_DEF_RE = /^ {0,3}\[[^\]]+\]:\s*(<[^>\n]*>|\S+)/;

function checkLinks(name, text, root, absFile) {
  const broken = [];
  let checked = 0;
  let external = 0;
  const lines = proseLines(text);
  for (const l of lines) {
    const dests = [...l.text.matchAll(INLINE_LINK_RE)].map((m) => m[1]);
    const def = l.text.match(REF_DEF_RE);
    if (def) dests.push(def[1]);
    for (let dest of dests) {
      if (dest.startsWith('<') && dest.endsWith('>')) dest = dest.slice(1, -1);
      if (/^[a-z][a-z0-9+.-]*:/i.test(dest) || dest.startsWith('//')) {
        external += 1; // offline check: never fetched
        continue;
      }
      checked += 1;
      const hashAt = dest.indexOf('#');
      const rawPath = hashAt === -1 ? dest : dest.slice(0, hashAt);
      const rawFrag = hashAt === -1 ? null : dest.slice(hashAt + 1);
      let relPath;
      let frag;
      try {
        relPath = decodeURIComponent(rawPath.split('?')[0]);
        frag = rawFrag === null ? null : decodeURIComponent(rawFrag);
      } catch {
        broken.push(`line ${l.n}: "${dest}" (malformed percent-encoding)`);
        continue;
      }
      const target = relPath === ''
        ? absFile
        : relPath.startsWith('/')
          ? path.join(root, relPath)
          : path.resolve(path.dirname(absFile), relPath);
      const relTarget = path.relative(root, target);
      if (relTarget.startsWith('..') || path.isAbsolute(relTarget)) {
        broken.push(`line ${l.n}: "${dest}" (points outside the repository)`);
        continue;
      }
      if (!existsSync(target)) {
        broken.push(`line ${l.n}: "${dest}" (no such file or directory: ${relTarget})`);
        continue;
      }
      if (frag === null || frag === '' || !statSync(target).isFile() || !/\.md$/i.test(target)) continue;
      if (!anchorsOf(target).has(frag) && !anchorsOf(target).has(frag.toLowerCase())) {
        broken.push(`line ${l.n}: "${dest}" (no heading or anchor "#${frag}" in ${relTarget || name})`);
      }
    }
  }
  if (broken.length) errors.push(`[${name}] links: ${broken.length} broken relative link(s): ${broken.join('; ')}`);
  else info.push(`[${name}] links: ${checked} relative link(s) resolved, ${external} external link(s) skipped (offline)`);
}

// ---------------------------------------------------------------- main
const ALL_CHECKS = ['completeness', 'references', 'board-alignment', 'policy-hygiene', 'traceability', 'links'];
const DEFAULT_CHECKS = ALL_CHECKS.slice(0, 5);
const argv = process.argv.slice(2);
let checks = DEFAULT_CHECKS;
let allMd = false;
let includeEvidence = false;
const fileArgs = [];
for (const arg of argv) {
  if (arg.startsWith('--checks=')) {
    checks = arg.slice('--checks='.length).split(',').map((c) => c.trim()).filter(Boolean);
    const unknown = checks.filter((c) => !ALL_CHECKS.includes(c));
    if (unknown.length || !checks.length) {
      console.error(`unknown or empty --checks value: ${unknown.join(', ') || '(empty)'}; valid: ${ALL_CHECKS.join(', ')}`);
      process.exit(2);
    }
  } else if (arg === '--all-md') allMd = true;
  else if (arg === '--include-evidence') includeEvidence = true;
  else if (arg.startsWith('--')) {
    console.error(`unknown option: ${arg}`);
    process.exit(2);
  } else fileArgs.push(arg);
}
const root = repoRoot();
let targets = fileArgs;
if (allMd) {
  const tracked = execFileSync('git', ['ls-files', '-z', '--', '*.md'], { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
    .split('\0')
    .filter((p) => p && (includeEvidence || !/(^|\/)tests\/evidence\//.test(p)));
  targets = [...new Set([...tracked, ...fileArgs])];
} else if (!targets.length) targets = ['TEST_STRATEGY.md'];
if (includeEvidence && !allMd) {
  console.error('--include-evidence only applies together with --all-md');
  process.exit(2);
}

console.log('doc-validation — Secure Password Manager');
console.log(`repo root: ${root}`);
console.log(`checks:    ${checks.join(', ')}`);
console.log(`targets:   ${targets.length > 10 ? `${targets.length} file(s)` : targets.join(', ')}`);
console.log('');

for (const target of targets) {
  const abs = path.isAbsolute(target) ? target : path.join(root, target);
  const name = path.relative(root, abs) || target;
  if (!existsSync(abs)) {
    errors.push(`[${name}] not found at ${abs}`);
    continue;
  }
  const st = statSync(abs);
  if (!st.isFile()) {
    errors.push(`[${name}] not a regular file`);
    continue;
  }
  const text = readFileSync(abs, 'utf8');
  console.log(`--- ${name} (${st.size} bytes, ${text.split('\n').length} lines) ---`);
  if (checks.includes('completeness')) checkCompleteness(name, text);
  if (checks.includes('references')) checkReferences(name, text, root);
  if (checks.includes('board-alignment')) checkBoardAlignment(name, text, root);
  if (checks.includes('policy-hygiene')) checkHygiene(name, text, root);
  if (checks.includes('traceability')) checkTraceability(name, text);
  if (checks.includes('links')) checkLinks(name, text, root, abs);
  console.log('');
}

// Stale hygiene exceptions: an entry for a checked file that waived nothing, or an entry whose file is gone.
if (hygieneExceptions) {
  const checked = new Set(targets.map((t) => path.relative(root, path.isAbsolute(t) ? t : path.join(root, t))));
  for (const e of hygieneExceptions) {
    const gone = !existsSync(path.join(root, e.file));
    if (e.used || !(gone || checked.has(e.file))) continue;
    const shown = e.kind === 'secret' ? '(value not shown)' : `"${e.value}"`;
    warnings.push(`policy-hygiene: stale entry in ${EXCEPTIONS_FILE} (${gone ? 'file not found' : 'waives nothing'}): ${e.file} ${e.kind} ${shown}`);
  }
}

for (const line of info) console.log(`OK    ${line}`);
for (const line of warnings) console.log(`WARN  ${line}`);
for (const line of errors) console.log(`ERROR ${line}`);
console.log('');
console.log(`summary: ${info.length} ok, ${warnings.length} warning(s), ${errors.length} error(s)`);
if (errors.length) {
  console.log('RESULT: FAIL');
  process.exit(1);
}
console.log('RESULT: PASS');
