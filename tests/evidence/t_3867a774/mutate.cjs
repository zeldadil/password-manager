// Mutation probe for t_3867a774 (run: node tests/evidence/t_3867a774/mutate.cjs).
// Each mutant breaks one claim of the ADR-014 CSV parser; the unit test file must turn red.
// A probe whose `from` text does not occur exactly once is reported INVALID, never SURVIVED.
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const web = path.resolve(__dirname, "../../../apps/web");
const SRC = "src/import/browserCsv.ts";
const TESTS = ["src/import/browserCsv.test.ts"];
const mutants = [
  // ── limits (§2) ──
  ["L1 file limit raised to 6 MiB", "maxFileBytes: 5 * 1024 * 1024,", "maxFileBytes: 6 * 1024 * 1024,"],
  ["L2 row limit 5,001", "maxRows: 5000,", "maxRows: 5001,"],
  ["L3 name cut at 256", "\n  name: 255,", "\n  name: 256,"],
  ["L4 username limit 256", "username: 255,", "username: 256,"],
  ["L5 uri limit 2,049", "uri: 2048,", "uri: 2049,"],
  ["L6 password limit 4,097", "password: 4096,", "password: 4097,"],
  ["L7 note limit 10,001", "note: 10000,", "note: 10001,"],
  ["L8 limits object mutable", "export const IMPORT_LIMITS = Object.freeze({", "export const IMPORT_LIMITS = ({"],
  ["L9 row limit checked after the file (not while parsing)", "if (rowNumber > IMPORT_LIMITS.maxRows) {", "if (false) {"],
  ["L10 row limit off by one (>=)", "if (rowNumber > IMPORT_LIMITS.maxRows) {", "if (rowNumber >= IMPORT_LIMITS.maxRows) {"],
  ["L11 blank lines counted as rows", "    if (isBlankRecord(fields)) return\n", ""],
  ["L12 file size not checked before reading", "  if (file.size > IMPORT_LIMITS.maxFileBytes) {\n    throw", "  if (false) {\n    throw"],
  ["L13 byte size not checked", "  if (bytes.byteLength > IMPORT_LIMITS.maxFileBytes) {", "  if (false) {"],
  ["L14 byte size off by one (>=)", "if (bytes.byteLength > IMPORT_LIMITS.maxFileBytes) {", "if (bytes.byteLength >= IMPORT_LIMITS.maxFileBytes) {"],
  // ── decoding (§1) ──
  ["D1 UTF-8 decoded leniently (not fatal)", "new TextDecoder('utf-8', { fatal: true })", "new TextDecoder('utf-8')"],
  ["D2 BOM kept in the text path", "text.charCodeAt(0) === 0xfeff ? text.slice(1) : text", "text"],
  // ── RFC 4180 reader (§1) ──
  ["R1 unterminated quote silently runs to the end of file", "        if (q === -1)\n          throw new ImportFileError(\n            'unterminated-quote',\n            FILE_MESSAGES.unterminated(openLine),\n            openLine,\n          )\n", "        if (q === -1) {\n          field += text.slice(i)\n          i = n\n          break\n        }\n"],
  ["R2 doubled quote not unescaped", "          field += '\"'\n", ""],
  ["R3 text after a closing quote accepted", "          throw new ImportFileError('misplaced-quote', FILE_MESSAGES.misplacedQuote(line), line)\n        }\n      }", "        }\n      }"],
  ["R4 quote inside an unquoted field accepted", "        if (c === 34)\n          throw new ImportFileError('misplaced-quote', FILE_MESSAGES.misplacedQuote(line), line)\n", ""],
  ["R5 CR not a record end", "if (c === 44 || c === 10 || c === 13) break", "if (c === 44 || c === 10) break"],
  ["R6 CRLF read as two breaks", "text.charCodeAt(i) === 13 && text.charCodeAt(i + 1) === 10 ? 2 : 1", "1"],
  ["R7 trailing line break makes an empty record", "    recordLine = line\n    if (i >= n) return\n", "    recordLine = line\n"],
  ["R8 line numbers ignore breaks inside quotes", "        line += countLineBreaks(chunk)\n", ""],
  ["R9 CRLF counted as two lines", "else if (c === 13 && s.charCodeAt(k + 1) !== 10) count += 1", "else if (c === 13) count += 1"],
  ["R10 unterminated error reports the current line, not the opening one", "FILE_MESSAGES.unterminated(openLine),\n            openLine,", "FILE_MESSAGES.unterminated(line),\n            line,"],
  ["R11 last record dropped when no trailing break", "    if (i >= n) {\n      onRecord(fields, recordLine)\n      return", "    if (i >= n) {\n      return"],
  // ── format detection (§1) ──
  ["F1 Chrome accepted with httpRealm", " && !index.has('httpRealm')", ""],
  ["F2 Firefox detection needs only url", "if (FIREFOX_COLUMNS.every((c) => index.has(c))) {", "if (index.has('url') && index.has('httpRealm')) {"],
  ["F3 header compared case-insensitively", "    if (index.has(name)) repeated.add(name)\n    else index.set(name, i)", "    if (index.has(name.toLowerCase())) repeated.add(name.toLowerCase())\n    else index.set(name.toLowerCase(), i)"],
  ["F4 duplicate read column accepted", "  if (dup !== undefined)\n", "  if (false)\n"],
  ["F5 unused duplicate column refused", "const dup = used.find((c) => repeated.has(c))", "const dup = [...repeated][0]"],
  ["F6 Firefox reads a note column", "columns.format === 'chrome' ? get('note') : ''", "get('note')"],
  ["F7 Firefox reads a name column", "columns.format === 'chrome' ? get('name').trim() : ''", "get('name').trim()"],
  // ── mapping, values (§2, §3) ──
  ["M1 uri not trimmed", "const uri = get('url').trim()", "const uri = get('url')"],
  ["M2 username trimmed", "const username = get('username')", "const username = get('username').trim()"],
  ["M3 password trimmed", "const password = get('password')", "const password = get('password').trim()"],
  ["M4 Chrome name not trimmed", "get('name').trim() : ''", "get('name') : ''"],
  ["M5 formula neutralised (leading = prefixed)", "    name,\n    nameTruncated", "    name: /^[=+\\-@]/.test(name) ? `'${name}` : name,\n    nameTruncated"],
  ["M6 column-count check removed", "  if (fields.length !== columns.width) {", "  if (false) {"],
  // ── validation and messages (§2) ──
  ["V1 empty password accepted", "  if (password === '') reasons.push('password-empty')\n", ""],
  ["V2 whitespace password refused", "if (password === '') reasons.push('password-empty')", "if (password.trim() === '') reasons.push('password-empty')"],
  ["V3 only the first reason reported", "return { rowNumber, reasons, message: `row ${rowNumber}: ${text.join('; ')}` }", "return { rowNumber, reasons: reasons.slice(0, 1), message: `row ${rowNumber}: ${text[0]}` }"],
  ["V4 message leaks the password", "message: `row ${rowNumber}: ${text.join('; ')}`", "message: `row ${rowNumber}: ${text.join('; ')} (${password.slice(0, 8)})`"],
  ["V5 message leaks the note", "message: `row ${rowNumber}: ${text.join('; ')}`", "message: `row ${rowNumber}: ${text.join('; ')}${notes.slice(0, 20)}`"],
  ["V6 invalid row keeps the username", "return { rowNumber, reasons, message:", "return { rowNumber, reasons, username, message:"],
  ["V7 column-count message leaks the row", "message: `row ${rowNumber}: expected ${columns.width} columns, found ${fields.length}`", "message: `row ${rowNumber}: expected ${columns.width} columns, found ${fields.join(',')}`"],
  ["V8 unterminated message leaks the field", "FILE_MESSAGES.unterminated(openLine),", "FILE_MESSAGES.unterminated(openLine) + text.slice(i, i + 30),"],
  ["V9 misplaced-quote message leaks the field", "        if (c === 34)\n          throw new ImportFileError('misplaced-quote', FILE_MESSAGES.misplacedQuote(line), line)", "        if (c === 34)\n          throw new ImportFileError('misplaced-quote', FILE_MESSAGES.misplacedQuote(line) + text.slice(i, j), line)"],
  // ── name (§2) ──
  ["N1 www. not stripped", "url.hostname.startsWith('www.') ? url.hostname.slice(4) : url.hostname", "url.hostname"],
  ["N2 any 'www' prefix stripped", "url.hostname.startsWith('www.') ? url.hostname.slice(4)", "url.hostname.startsWith('www') ? url.hostname.slice(3).replace(/^\\./, '')"],
  ["N3 android opaque host used as name", "  if (!HOST_SCHEMES.has(url.protocol)) return ''\n", ""],
  ["N4 only http(s) hosts", "const HOST_SCHEMES = new Set(['http:', 'https:', 'ftp:', 'ws:', 'wss:'])", "const HOST_SCHEMES = new Set(['http:', 'https:'])"],
  ["N5 raw url fallback skipped", "  if (uri !== '') return uri\n", ""],
  ["N6 username fallback skipped", "  if (user !== '') return user\n", ""],
  ["N7 username fallback not trimmed", "  const user = username.trim()", "  const user = username"],
  ["N8 fixed 'Imported login' without row number", "return `Imported login ${rowNumber}`", "return 'Imported login'"],
  ["N9 long name makes the row invalid", "  const name = cut(full, IMPORT_LIMITS.name)\n", "  if (full.length > IMPORT_LIMITS.name) return { rowNumber, reasons: [], message: `row ${rowNumber}: name too long` }\n  const name = full\n"],
  ["N10 truncation flag always false", "nameTruncated: name.length !== full.length,", "nameTruncated: false,"],
  ["N11 cut splits a surrogate pair", "const end = isHighSurrogate(s.charCodeAt(max - 1)) ? max - 1 : max", "const end = max"],
  ["N12 long name not cut", "  if (s.length <= max) return s\n", "  return s\n"],
  // ── duplicate key (§4) ──
  ["K1 key uses the full uri, not the origin", "    if (origin !== 'null') place = origin\n", ""],
  ["K2 username compared case-sensitively", "const parts = [place, username.toLowerCase()]", "const parts = [place, username]"],
  ["K3 name never added", "  if (uri === '' && username === '') parts.push(entry.name)\n", ""],
  ["K4 name always added", "if (uri === '' && username === '') parts.push(entry.name)", "parts.push(entry.name)"],
  ["K5 opaque origin 'null' used as key", "if (origin !== 'null') place = origin", "place = origin"],
  ["K6 row key on the untrimmed/uncut values", "duplicateKey: duplicateKey({ name, uri, username }),", "duplicateKey: duplicateKey({ name: full, uri: get('url'), username }),"],
  ["K7 raw uri key lower-cased", "  let place = uri\n", "  let place = uri.toLowerCase()\n"],
  // ── test-only fixtures stay out of application code ──
  ["G1 application module imports the fixtures", "export const IMPORT_LIMITS = Object.freeze({", "import './browserCsvFixtures'\nexport const IMPORT_LIMITS = Object.freeze({"],
];
const out = [];
for (const [name, from, to] of mutants) {
  const p = `${web}/${SRC}`;
  const orig = fs.readFileSync(p, "utf8");
  const n = orig.split(from).length - 1;
  if (n !== 1) {
    out.push(`${name}: INVALID PROBE (from occurs ${n}x)`);
    continue;
  }
  try {
    fs.writeFileSync(p, orig.replace(from, () => to));
    const r = spawnSync("npx", ["vitest", "run", ...TESTS], { cwd: web, encoding: "utf8" });
    const txt = (r.stdout || "") + (r.stderr || "");
    const failed = [...txt.matchAll(/^\s*× (.*?)(?: \d+ms)?$/gm)].map((m) => m[1].trim());
    const summary = (txt.match(/Tests\s+.*$/m) || ["?"])[0];
    const verdict = r.status !== 0 && failed.length ? "KILLED" : r.status !== 0 ? "ERROR (no failing test: syntax?)" : "SURVIVED";
    out.push(`${name}: ${verdict} — ${summary}`);
    for (const f of failed) out.push(`    × ${f}`);
  } finally {
    fs.writeFileSync(p, orig);
  }
}
fs.writeFileSync(path.join(__dirname, "mutation-results.txt"), out.join("\n") + "\n");
console.log(out.join("\n"));
