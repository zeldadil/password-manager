#!/usr/bin/env node
/**
 * scan-test-data.mjs — synthetic-data enforcement (SEC-001 AR-4).
 *
 * Implemented by QA-001e; false positives fixed and wired into CI by t_369122b2.
 * Backs the `pnpm scan:test-data` check named in TEST_STRATEGY.md §7. CI runs it
 * in the required `lint-typecheck` job, next to its self-test
 * (`scripts/qa/scan-test-data.selftest.mjs`).
 *
 * Scans test-relevant files (everything under tests/, plus *.test|spec.* files,
 * __snapshots__/ and *.snap under apps/ and packages/) for forbidden real-world
 * material:
 *
 *   1. real domains — a URL on any non-reserved TLD, or a bare hostname on a
 *      curated list of common real TLDs,
 *   2. dictionary / human-memorized passwords,
 *   3. secret-shaped material (private-key blocks, cloud tokens, JWTs, long
 *      base64 blobs, inline credential assignments),
 *   4. emails on non-reserved domains (PII).
 *
 * Reserved TLDs (.test, .invalid, .example, .localhost) and `localhost` are
 * exempt by design (AR-4).
 *
 * What is NOT read as data (each rule has a self-test case, both directions):
 *   - binary files (a NUL byte in the first 8 KiB, e.g. PNG snapshots) — they
 *     are skipped and counted; a byte run such as "S.Es" is not a hostname;
 *   - in JS/TS source, a bare hostname that sits in code, outside any string
 *     literal or comment: `doc.info`, `fk.to`, `test.info()` are property
 *     accesses. The same text inside a string or a comment is still a finding,
 *     and URLs and e-mails are findings wherever they appear;
 *   - a token that names a file or directory tracked in this repository
 *     (`regen-dispersion.sh`, `apps/web/src/components/X.test.tsx`) — for the
 *     bare-hostname and the long-base64 rules only;
 *   - a long base64 run with no digit (a random 40-char base64 string lacks a
 *     digit with probability < 0.2 %; paths and prose always do);
 *   - an inline credential assignment whose value is built at run time
 *     (a template literal containing `${`), which is how fixtures generate
 *     per-run secrets (tests/fixtures/README.md).
 *   - Markdown lines that name an anti-pattern ("forbidden", "do not use", ...)
 *     are not checked for dictionary passwords; a negative assertion line
 *     (`not.toContain`, `reject`, ...) is not either.
 *
 * Anything else that must stay as written (e.g. a test that asserts the real
 * attribution link a component renders) goes in
 * scripts/qa/scan-test-data.exceptions.json: one entry waives one finding kind
 * with one exact value in one file, with a reason. Stale entries are warned.
 *
 * Usage
 *   node scripts/qa/scan-test-data.mjs               # scan the repo's test tree
 *   node scripts/qa/scan-test-data.mjs path ...      # scan specific files/dirs
 *
 * Exit codes: 0 = clean, 1 = one or more findings, 2 = invalid exceptions file.
 */

import { readFileSync, statSync, readdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ------------------------------------------------------------------ patterns
const BASE64_RE = /\b[A-Za-z0-9+/]{40,}={0,2}\b/g;
const INLINE_CRED_RE = /\b(?:api[_-]?key|secret|passwd|password|token)\s*[:=]\s*(["'`])((?:(?!\1)[^\n]){12,}?)\1/gi;

const SECRET_SHAPES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key block"],
  [/\bAKIA[0-9A-Z]{16}\b/, "AWS access key id"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/, "GitHub token"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/, "GitHub PAT"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, "Slack token"],
  [/\bsk-[A-Za-z0-9]{20,}\b/, "OpenAI-style API key"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/, "JWT"],
];

const DICTIONARY_PASSWORDS = [
  "password123",
  "Password123!",
  "correct-horse-battery-staple",
  "correct horse battery staple",
  "letmein",
  "qwerty123",
  "admin123",
  "changeme",
  "hunter2",
  "P@ssw0rd",
  "welcome123",
  "iloveyou",
  "monkey123",
  "passw0rd",
  "secret123",
  "trustno1",
];

const RESERVED_TLDS = ["test", "invalid", "example", "localhost"];

// Common real TLDs to reject in bare hostnames. Kept to a curated list so code
// identifiers like `foo.bar.ts` are not falsely flagged as domains. URLs are
// checked against every TLD (see URL_RE).
const REAL_TLDS = [
  "com", "net", "org", "io", "dev", "ai", "co", "uk", "us", "de", "fr", "es",
  "it", "nl", "ru", "cn", "jp", "in", "br", "ca", "au", "nz", "ch", "at", "be",
  "se", "no", "dk", "fi", "pl", "cz", "gr", "pt", "ie", "app", "cloud", "xyz",
  "info", "biz", "me", "tv", "gg", "sh", "so", "ly", "to", "im", "run", "site",
  "online", "tech", "store", "space", "fun", "live", "pro", "shop", "wtf",
];

const URL_RE = /\bhttps?:\/\/([A-Za-z0-9.-]+\.[A-Za-z][A-Za-z0-9-]*)\b/gi;
const BARE_HOST_RE = new RegExp(`\\b[A-Za-z0-9-]+\\.(?:${REAL_TLDS.join("|")})\\b`, "gi");
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.(?:[A-Za-z]{2,}))\b/g;
// A token made of path characters — the unit matched against tracked repo paths.
const PATH_TOKEN_RE = /[A-Za-z0-9_@+-][A-Za-z0-9_.@+/-]*/g;

const FORBIDDEN_HINTS = /forbidden|never use|not allowed|anti-pattern|must not|do not use/i;

// A line that asserts a value is NOT one of these patterns (negative test /
// hygiene assertion) is not test data — it is a test *about* hygiene.
const NEGATION_HINTS = /not\.to(Match|Equal|Be|Contain)|\bnot\s+(?:contain|equal|include|match)\b|!==|!=\b|must\s+not|should\s+not|does\s+not|is\s+not|\bnever\b|\bforbid|\breject/i;

const CODE_FILE_RE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const EXCEPTIONS_FILE = "scripts/qa/scan-test-data.exceptions.json";
const EXCEPTION_KINDS = ["domain", "email", "password", "secret"];

// ------------------------------------------------------------------ helpers
function repoRoot() {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  } catch {
    return process.cwd();
  }
}

/** Tracked files, their basenames and every directory prefix — a token that
 *  equals one of these names a repo file, it is not a hostname or key material. */
function trackedNames(root) {
  const names = new Set();
  let out = "";
  try {
    out = execFileSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return names;
  }
  for (const f of out.split("\0")) {
    if (!f) continue;
    names.add(f);
    const parts = f.split("/");
    names.add(parts[parts.length - 1]);
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      names.add(dir);
      names.add(`${dir}/`);
    }
  }
  return names;
}

const SKIP_DIRS = new Set([
  "node_modules", ".git", ".worktrees", "dist", "build", "coverage",
  ".nyc_output", ".cache", "test-results",
  // QA evidence transcripts (tests/evidence/) are report artifacts, not test
  // data — they may legitimately quote what this scanner flagged. The
  // whole-repo secret scan (gitleaks/truffleHog in the secret-scan job) and the
  // docs-lint policy-hygiene check (Markdown under tests/evidence/) remain the
  // backstop there.
  "evidence",
]);

const TEST_FILE_RE = /\.(test|spec)\.(ts|tsx|js|jsx|mjs)$/;
const SNAP_DIR_RE = /__snapshots__/;

/** @param {boolean} all — when true, collect every file (used for `tests/`,
 *  which is entirely test data); when false, collect only test files (used for
 *  apps/ and packages/, whose source is production code). */
function collectFiles(dir, out = new Set(), all = false) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith(".") && e.name !== ".github") continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      collectFiles(full, out, all);
    } else if (e.isFile()) {
      const isTest = all || TEST_FILE_RE.test(e.name) || SNAP_DIR_RE.test(full) || /\.snap$/.test(e.name);
      if (isTest) out.add(full);
    }
  }
  return out;
}

function defaultTargets(root) {
  const files = new Set();
  const testsDir = path.join(root, "tests");
  // everything under tests/ is test data (fixtures, snapshots, specs) — scan it all
  if (existsSync(testsDir)) collectFiles(testsDir, files, true);

  for (const base of ["apps", "packages"]) {
    const abs = path.join(root, base);
    if (!existsSync(abs)) continue;
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      if (!e.isDirectory() || SKIP_DIRS.has(e.name)) continue;
      // only collect test files from app/package source, not production code
      collectFiles(path.join(abs, e.name), files, false);
    }
  }
  return [...files];
}

function normalizeTargets(root, argvPaths) {
  if (!argvPaths.length) return defaultTargets(root);
  const files = new Set();
  for (const p of argvPaths) {
    const abs = path.isAbsolute(p) ? p : path.join(root, p);
    if (!existsSync(abs)) continue;
    const st = statSync(abs);
    if (st.isDirectory()) collectFiles(abs, files, true);
    else if (st.isFile()) files.add(abs);
  }
  return [...files];
}

/**
 * For JS/TS source: per line, a string of the same length where "c" marks a
 * code character and "s" a character inside a string literal or a comment.
 * Single/double-quoted strings end at the line end (JS forbids raw newlines
 * there); template literals and block comments carry over lines. Regex
 * literals are not recognised: a quote inside one opens a string until the end
 * of the line, which can only add findings (fail-closed), never hide one.
 */
function codeMaskLines(text) {
  const masks = [];
  let state = "code"; // code | sq | dq | tpl | block
  // `${ … }` inside a template literal is code again: each open interpolation
  // keeps its brace depth here, and its closing brace returns to "tpl".
  const interp = [];
  for (const line of text.split("\n")) {
    let mask = "";
    if (state === "sq" || state === "dq") state = "code";
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      const next = line[i + 1];
      if (state === "code") {
        if (ch === "/" && next === "/") {
          mask += "s".repeat(line.length - i);
          break;
        }
        if (ch === "/" && next === "*") { state = "block"; mask += "ss"; i++; continue; }
        if (ch === "'") { state = "sq"; mask += "s"; continue; }
        if (ch === '"') { state = "dq"; mask += "s"; continue; }
        if (ch === "`") { state = "tpl"; mask += "s"; continue; }
        if (interp.length) {
          if (ch === "{") interp[interp.length - 1]++;
          else if (ch === "}") {
            if (interp[interp.length - 1] === 0) { interp.pop(); state = "tpl"; mask += "s"; continue; }
            interp[interp.length - 1]--;
          }
        }
        mask += "c";
        continue;
      }
      if (state === "block") {
        if (ch === "*" && next === "/") { state = "code"; mask += "ss"; i++; continue; }
        mask += "s";
        continue;
      }
      // inside a string literal
      if (ch === "\\") { mask += "ss"; i++; continue; }
      if (state === "tpl" && ch === "$" && next === "{") { interp.push(0); state = "code"; mask += "ss"; i++; continue; }
      if ((state === "sq" && ch === "'") || (state === "dq" && ch === '"') || (state === "tpl" && ch === "`")) {
        state = "code";
      }
      mask += "s";
    }
    masks.push(mask.padEnd(line.length, state === "code" ? "c" : "s"));
  }
  return masks;
}

/** Blank out every token that names a tracked repo file/directory. */
function maskRepoPaths(line, tracked) {
  if (!tracked.size) return line;
  return line.replace(PATH_TOKEN_RE, (tok) => {
    const trimmed = tok.replace(/[.,;:]+$/, "");
    const bare = trimmed.replace(/^\.\//, "");
    if (tracked.has(bare)) return " ".repeat(trimmed.length) + tok.slice(trimmed.length);
    return tok;
  });
}

const isReservedHost = (host) => {
  const h = host.toLowerCase();
  return RESERVED_TLDS.some((t) => h === t || h.endsWith(`.${t}`));
};
const isIpLike = (host) => /^[0-9.]+$/.test(host);

/**
 * Scan one file's text.
 * @returns {{kind: string, value: string, message: string}[]}
 */
export function scanText(text, { isCode = false, tracked = new Set() } = {}) {
  const findings = [];
  const add = (kind, value, message) => findings.push({ kind, value, message });
  const lines = text.split("\n");
  const masks = isCode ? codeMaskLines(text) : null;
  lines.forEach((line, i) => {
    const n = i + 1;
    const isDocLine = FORBIDDEN_HINTS.test(line);
    const isNegation = NEGATION_HINTS.test(line);
    const pathMasked = maskRepoPaths(line, tracked);

    for (const [re, label] of SECRET_SHAPES) {
      const m = line.match(re);
      if (m) add("secret", m[0], `line ${n}: secret-shaped material (${label})`);
    }
    for (const m of pathMasked.matchAll(BASE64_RE)) {
      if (!/[0-9]/.test(m[0])) continue; // paths and prose, not random key material
      add("secret", m[0], `line ${n}: secret-shaped material (long base64 blob (possible key material))`);
    }
    for (const m of line.matchAll(INLINE_CRED_RE)) {
      if (m[1] === "`" && m[2].includes("${")) continue; // generated at run time
      add("secret", m[0], `line ${n}: secret-shaped material (inline credential assignment)`);
    }

    // Dictionary passwords are only a finding when used as data, not when a
    // negative test or hygiene assertion lists them as something to reject.
    if (!isNegation && !isDocLine) {
      for (const pw of DICTIONARY_PASSWORDS) {
        if (line.toLowerCase().includes(pw.toLowerCase())) {
          add("password", pw, `line ${n}: dictionary/memorized password ("${pw}")`);
        }
      }
    }

    // URLs: any non-reserved host, in code, strings, comments and prose alike.
    const urlSpans = [];
    for (const m of line.matchAll(URL_RE)) {
      urlSpans.push([m.index, m.index + m[0].length]);
      const host = m[1].toLowerCase();
      if (isReservedHost(host) || isIpLike(host)) continue;
      add("domain", host, `line ${n}: real (non-reserved) domain "${m[0]}"`);
    }
    // Bare hostnames on common real TLDs — not inside a URL already reported,
    // not a tracked repo path, and (in JS/TS) not a property access in code.
    for (const m of pathMasked.matchAll(BARE_HOST_RE)) {
      const start = m.index;
      if (urlSpans.some(([a, b]) => start >= a && start < b)) continue;
      if (masks && masks[i][start] === "c") continue;
      const prev = pathMasked[start - 1];
      if (prev === "@") continue; // e-mail domain, judged by the e-mail rule
      add("domain", m[0].toLowerCase(), `line ${n}: real (non-reserved) domain "${m[0]}"`);
    }

    for (const m of line.matchAll(EMAIL_RE)) {
      if (isReservedHost(m[1])) continue;
      add("email", m[0].toLowerCase(), `line ${n}: non-reserved email domain "${m[0]}"`);
    }
  });
  return findings;
}

function isBinary(buf) {
  const end = Math.min(buf.length, 8192);
  for (let i = 0; i < end; i++) if (buf[i] === 0) return true;
  return false;
}

function loadExceptions(root) {
  const abs = path.join(root, EXCEPTIONS_FILE);
  if (!existsSync(abs)) return [];
  const fail = (msg) => {
    console.error(`invalid ${EXCEPTIONS_FILE}: ${msg}`);
    process.exit(2);
  };
  let data;
  try {
    data = JSON.parse(readFileSync(abs, "utf8"));
  } catch (e) {
    fail(`not valid JSON (${e.message})`);
  }
  if (!data || !Array.isArray(data.exceptions)) fail('top-level "exceptions" array is missing');
  return data.exceptions.map((e, i) => {
    const where = `exceptions[${i}]`;
    if (!e || typeof e !== "object") fail(`${where} is not an object`);
    for (const key of ["file", "kind", "value", "reason"]) {
      if (typeof e[key] !== "string" || !e[key].trim()) fail(`${where}.${key} must be a non-empty string`);
    }
    if (!EXCEPTION_KINDS.includes(e.kind)) fail(`${where}.kind must be one of ${EXCEPTION_KINDS.join(", ")}`);
    if (e.kind === "secret") fail(`${where}: secret-shaped findings cannot be waived — generate the value at run time`);
    if (e.reason.trim().length < 20) fail(`${where}.reason is too short: say why this is not real data`);
    if (path.isAbsolute(e.file) || e.file.includes("\\")) fail(`${where}.file must be a repo-relative POSIX path`);
    return { ...e, used: 0 };
  });
}

// ------------------------------------------------------------------ main
function main() {
  const root = repoRoot();
  const targets = normalizeTargets(root, process.argv.slice(2));
  const tracked = trackedNames(root);
  const exceptions = loadExceptions(root);

  console.log("scan:test-data — synthetic-data enforcement (AR-4)");
  console.log(`repo root: ${root}`);
  console.log(`scanning:  ${targets.length} test file(s)`);
  console.log("");

  const allFindings = [];
  let scanned = 0;
  let binary = 0;
  let waivedCount = 0;
  for (const file of targets.sort()) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    let buf;
    try {
      buf = readFileSync(file);
    } catch {
      console.log(`  SKIP  ${rel} (unreadable)`);
      continue;
    }
    if (isBinary(buf)) {
      binary++;
      continue;
    }
    scanned++;
    const findings = scanText(buf.toString("utf8"), { isCode: CODE_FILE_RE.test(file), tracked });
    const open = [];
    for (const f of findings) {
      const ex = exceptions.find((e) => e.file === rel && e.kind === f.kind && e.value.toLowerCase() === f.value.toLowerCase());
      if (ex) {
        ex.used++;
        waivedCount++;
        console.log(`  WAIVE ${rel} ${f.message} — ${EXCEPTIONS_FILE}`);
      } else open.push(f);
    }
    if (open.length) {
      console.log(`  FAIL  ${rel}`);
      for (const f of open) {
        console.log(`        ${f.message}`);
        allFindings.push(`${rel}:${f.message}`);
      }
    }
  }
  for (const e of exceptions) {
    if (!e.used && (process.argv.length <= 2)) {
      console.log(`  WARN  stale exception: ${e.kind} "${e.value}" in ${e.file} waives nothing — remove it`);
    }
  }

  console.log("");
  console.log(`scanned ${scanned} file(s), skipped ${binary} binary file(s), ${waivedCount} waived, ${allFindings.length} finding(s)`);
  if (allFindings.length) {
    console.log("RESULT: FAIL — synthetic-data policy violated");
    process.exit(1);
  }
  console.log("RESULT: PASS — no real secret, real domain, or dictionary password in test data");
  process.exit(0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
