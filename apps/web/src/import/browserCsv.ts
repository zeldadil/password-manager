/**
 * Browser password-export CSV parsing (ADR-014 §1, §2 and the §4 key), t_3867a774.
 *
 * Pure module: no UI, no network, no storage, no logging. It turns a Firefox or Chrome
 * password export into rows ready for the import screen (t_810a63ad), which encrypts each
 * row with the vault key before anything leaves the browser (ADR-014 §5).
 *
 * Security rules this module keeps:
 * - Error texts (file errors and invalid-row reports) carry a line or row number and a
 *   reason only: never a password, a note, or any other cell value, and never a full row.
 * - It never logs and never keeps state between calls; the caller owns (and drops) the
 *   returned rows.
 * - Every string of a returned row is an independent copy ({@link detachString}), never a
 *   slice of the decoded text: the file text is garbage once parsing ends, and a row field
 *   kept later (report, "Retry") holds its own value only (ADR-014 §5.4, t_2914ae3d).
 * - Values are data, not formulas: `=`, `+`, `-`, `@` at the start of a cell are kept as
 *   typed (ADR-014 §2 "no formula neutralisation"; the export ADR must neutralise).
 *
 * The CSV reader is project code (ADR-013 §2.1, ADR-014 §1): RFC 4180 — fields separated by
 * commas, records by CRLF or LF; a field in double quotes may contain commas, line breaks
 * and doubled quotes (`""`). A quoted field that is never closed, or a quote that is
 * misplaced, refuses the whole file: nothing is silently merged or guessed.
 */

/** ADR-014 §2 import limits (client-side; not an API contract). */
export const IMPORT_LIMITS = Object.freeze({
  /** File size, checked before the file is read. */
  maxFileBytes: 5 * 1024 * 1024,
  /** Data rows (the header excluded), counted while parsing. */
  maxRows: 5000,
  /** A longer name is cut, never an invalid row (architect, t_3867a774). */
  name: 255,
  username: 255,
  uri: 2048,
  password: 4096,
  note: 10000,
})

export type BrowserCsvFormat = 'firefox' | 'chrome'

/** One valid entry, as the import screen will create it. Holds plaintext secrets. */
export interface ImportRow {
  /** 1-based data row number: the first entry after the header is row 1; blank lines are not rows. */
  rowNumber: number
  /** Trimmed, at most {@link IMPORT_LIMITS.name} characters, never empty. */
  name: string
  /** True when the name was longer than the limit and was cut. */
  nameTruncated: boolean
  /** Trimmed; '' when the export had no URL. */
  uri: string
  /** Verbatim. */
  username: string
  /** Verbatim, never empty. Secret: encrypt, never render, never log. */
  password: string
  /** Chrome `note`, verbatim; '' for Firefox or no note. Secret (ADR-014 §3): encrypted as `notes`. */
  notes: string
  /** ADR-014 §4 duplicate key of this row (see {@link duplicateKey}). */
  duplicateKey: string
}

export type InvalidRowReason =
  | 'column-count'
  | 'password-empty'
  | 'password-too-long'
  | 'username-too-long'
  | 'uri-too-long'
  | 'note-too-long'

/** A skipped row: number and reasons only, never a cell value. */
export interface InvalidImportRow {
  rowNumber: number
  reasons: InvalidRowReason[]
  /** e.g. "row 17: password empty". Contains no value from the file. */
  message: string
}

export interface BrowserCsvParseResult {
  format: BrowserCsvFormat
  rows: ImportRow[]
  invalid: InvalidImportRow[]
  /** rows.length + invalid.length. */
  dataRowCount: number
}

export type ImportFileErrorCode =
  | 'file-too-large'
  | 'too-many-rows'
  | 'invalid-utf8'
  | 'unterminated-quote'
  | 'misplaced-quote'
  | 'unknown-format'
  | 'duplicate-column'

/** The whole file is refused. The message names the limit or the line, never a value. */
export class ImportFileError extends Error {
  readonly code: ImportFileErrorCode
  /** Physical line (1-based) where the CSV syntax error starts, when there is one. */
  readonly line?: number

  constructor(code: ImportFileErrorCode, message: string, line?: number) {
    super(message)
    this.name = 'ImportFileError'
    this.code = code
    if (line !== undefined) this.line = line
  }
}

const fmt = (n: number) => n.toLocaleString('en-US')

const FIREFOX_COLUMNS = ['url', 'username', 'password', 'httpRealm', 'formActionOrigin'] as const
const CHROME_COLUMNS = ['name', 'url', 'username', 'password'] as const

const FILE_MESSAGES = {
  tooLarge: () =>
    `The file is too large. The limit is ${IMPORT_LIMITS.maxFileBytes / (1024 * 1024)} MiB.`,
  tooManyRows: () =>
    `The file has more than ${fmt(IMPORT_LIMITS.maxRows)} entries. The limit is ${fmt(IMPORT_LIMITS.maxRows)} entries per import.`,
  invalidUtf8: () => 'The file is not valid UTF-8 text. Export it again from the browser.',
  unterminated: (line: number) =>
    `Line ${line}: a quoted field is never closed. The file was not imported.`,
  misplacedQuote: (line: number) =>
    `Line ${line}: a double quote is misplaced. The file was not imported.`,
  unknownFormat: () =>
    'This file is not a Firefox or Chrome password export. Supported headers: Firefox (url, username, password, httpRealm, formActionOrigin) and Chrome (name, url, username, password).',
  duplicateColumn: (column: string) =>
    `The header has the column "${column}" more than once. The file was not imported.`,
}

const REASON_TEXT: Record<Exclude<InvalidRowReason, 'column-count'>, string> = {
  'password-empty': 'password empty',
  'password-too-long': `password longer than ${fmt(IMPORT_LIMITS.password)} characters`,
  'username-too-long': `username longer than ${fmt(IMPORT_LIMITS.username)} characters`,
  'uri-too-long': `URL longer than ${fmt(IMPORT_LIMITS.uri)} characters`,
  'note-too-long': `note longer than ${fmt(IMPORT_LIMITS.note)} characters`,
}

/**
 * RFC 4180 reader. Calls `onRecord` once per record, in order, as soon as the record ends,
 * so the caller can stop early by throwing (the row limit). `line` is the physical line
 * the record starts on. A trailing line break does not make an extra record; an empty
 * line is reported as a record with one empty field.
 */
export function readCsvRecords(
  text: string,
  onRecord: (fields: string[], line: number) => void,
): void {
  const n = text.length
  let i = 0
  let line = 1
  let fields: string[] = []
  let recordLine = 1

  for (;;) {
    let field: string
    if (text.charCodeAt(i) === 34 /* " */) {
      const openLine = line
      i += 1
      field = ''
      for (;;) {
        const q = text.indexOf('"', i)
        if (q === -1)
          throw new ImportFileError(
            'unterminated-quote',
            FILE_MESSAGES.unterminated(openLine),
            openLine,
          )
        const chunk = text.slice(i, q)
        line += countLineBreaks(chunk)
        field += chunk
        if (text.charCodeAt(q + 1) === 34) {
          field += '"'
          i = q + 2
          continue
        }
        i = q + 1
        break
      }
      if (i < n) {
        const c = text.charCodeAt(i)
        if (c !== 44 /* , */ && c !== 10 /* \n */ && c !== 13 /* \r */) {
          throw new ImportFileError('misplaced-quote', FILE_MESSAGES.misplacedQuote(line), line)
        }
      }
    } else {
      let j = i
      while (j < n) {
        const c = text.charCodeAt(j)
        if (c === 44 || c === 10 || c === 13) break
        if (c === 34)
          throw new ImportFileError('misplaced-quote', FILE_MESSAGES.misplacedQuote(line), line)
        j += 1
      }
      field = text.slice(i, j)
      i = j
    }
    fields.push(field)

    if (i >= n) {
      onRecord(fields, recordLine)
      return
    }
    if (text.charCodeAt(i) === 44) {
      i += 1
      continue
    }
    // A line break: CRLF, LF, or a lone CR.
    i += text.charCodeAt(i) === 13 && text.charCodeAt(i + 1) === 10 ? 2 : 1
    line += 1
    onRecord(fields, recordLine)
    fields = []
    recordLine = line
    if (i >= n) return
  }
}

function countLineBreaks(s: string): number {
  let count = 0
  for (let k = 0; k < s.length; k += 1) {
    const c = s.charCodeAt(k)
    if (c === 10) count += 1
    else if (c === 13 && s.charCodeAt(k + 1) !== 10) count += 1
  }
  return count
}

interface Columns {
  format: BrowserCsvFormat
  index: Map<string, number>
  width: number
}

function detectFormat(header: string[]): Columns {
  const index = new Map<string, number>()
  const repeated = new Set<string>()
  header.forEach((name, i) => {
    if (index.has(name)) repeated.add(name)
    else index.set(name, i)
  })
  let format: BrowserCsvFormat
  let used: readonly string[]
  if (FIREFOX_COLUMNS.every((c) => index.has(c))) {
    format = 'firefox'
    used = ['url', 'username', 'password']
  } else if (CHROME_COLUMNS.every((c) => index.has(c)) && !index.has('httpRealm')) {
    format = 'chrome'
    used = ['name', 'url', 'username', 'password', 'note']
  } else {
    throw new ImportFileError('unknown-format', FILE_MESSAGES.unknownFormat())
  }
  // Only a column we read can be ambiguous; `used` holds our constants, so the message
  // never echoes file content.
  const dup = used.find((c) => repeated.has(c))
  if (dup !== undefined)
    throw new ImportFileError('duplicate-column', FILE_MESSAGES.duplicateColumn(dup))
  return { format, index, width: header.length }
}

function isBlankRecord(fields: string[]): boolean {
  return fields.length === 1 && fields[0] === ''
}

/** Cuts to `max` UTF-16 units without splitting a surrogate pair. */
function cut(s: string, max: number): string {
  if (s.length <= max) return s
  const end = isHighSurrogate(s.charCodeAt(max - 1)) ? max - 1 : max
  return s.slice(0, end)
}

function isHighSurrogate(c: number): boolean {
  return c >= 0xd800 && c <= 0xdbff
}

/**
 * WHATWG "special" schemes, whose URLs carry a real (DNS/IP) host. A non-special URL such as
 * `android://hash@app.id/` only has an opaque host: ADR-014 §2 treats it as "no host".
 */
const HOST_SCHEMES = new Set(['http:', 'https:', 'ftp:', 'ws:', 'wss:'])

/** Host of a URL with a real host, without a leading `www.`; '' when there is none. */
function hostOf(uri: string): string {
  let url: URL
  try {
    url = new URL(uri)
  } catch {
    return ''
  }
  if (!HOST_SCHEMES.has(url.protocol)) return ''
  return url.hostname.startsWith('www.') ? url.hostname.slice(4) : url.hostname
}

/** ADR-014 §2 name fallback: host, raw url, username, then `Imported login <n>`. */
function fallbackName(uri: string, username: string, rowNumber: number): string {
  const host = hostOf(uri)
  if (host !== '') return host
  if (uri !== '') return uri
  const user = username.trim()
  if (user !== '') return user
  return `Imported login ${rowNumber}`
}

/**
 * ADR-014 §4 duplicate key, for an imported row or an existing vault resource (pass the
 * values as stored: `name` and `uri` already trimmed; a missing uri/username as null or '').
 * - the normalised origin of `uri` (scheme, host, port; lower-cased; default port dropped),
 *   or the raw `uri` string when it is not a URL with an origin;
 * - plus `username`, compared case-insensitively;
 * - plus `name`, only when `uri` and `username` are both empty.
 */
export function duplicateKey(entry: {
  name: string
  uri: string | null | undefined
  username: string | null | undefined
}): string {
  const uri = entry.uri ?? ''
  const username = entry.username ?? ''
  let place = uri
  try {
    const origin = new URL(uri).origin
    if (origin !== 'null') place = origin
  } catch {
    // Not a URL: the raw string is the key.
  }
  const parts = [place, username.toLowerCase()]
  if (uri === '' && username === '') parts.push(entry.name)
  return JSON.stringify(parts)
}

/** Parses decoded text (a leading UTF-8 BOM is dropped). Throws {@link ImportFileError}. */
export function parseBrowserCsvText(text: string): BrowserCsvParseResult {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  let columns: Columns | null = null
  const rows: ImportRow[] = []
  const invalid: InvalidImportRow[] = []
  let rowNumber = 0

  readCsvRecords(source, (fields) => {
    if (columns === null) {
      columns = detectFormat(fields)
      return
    }
    if (isBlankRecord(fields)) return
    rowNumber += 1
    if (rowNumber > IMPORT_LIMITS.maxRows) {
      throw new ImportFileError('too-many-rows', FILE_MESSAGES.tooManyRows())
    }
    const outcome = mapRow(columns, fields, rowNumber)
    if ('reasons' in outcome) invalid.push(outcome)
    else rows.push(outcome)
  })

  // readCsvRecords always reports at least one record, so the header was seen.
  const { format } = columns as unknown as Columns
  return { format, rows, invalid, dataRowCount: rows.length + invalid.length }
}

function mapRow(
  columns: Columns,
  fields: string[],
  rowNumber: number,
): ImportRow | InvalidImportRow {
  if (fields.length !== columns.width) {
    // A short or long row may have shifted a password into a displayed column: skip it.
    return {
      rowNumber,
      reasons: ['column-count'],
      message: `row ${rowNumber}: expected ${columns.width} columns, found ${fields.length}`,
    }
  }
  const get = (column: string) => {
    const at = columns.index.get(column)
    return at === undefined ? '' : fields[at]
  }
  const uri = get('url').trim()
  const username = get('username')
  const password = get('password')
  const notes = columns.format === 'chrome' ? get('note') : ''

  const reasons: InvalidRowReason[] = []
  if (password === '') reasons.push('password-empty')
  if (password.length > IMPORT_LIMITS.password) reasons.push('password-too-long')
  if (username.length > IMPORT_LIMITS.username) reasons.push('username-too-long')
  if (uri.length > IMPORT_LIMITS.uri) reasons.push('uri-too-long')
  if (notes.length > IMPORT_LIMITS.note) reasons.push('note-too-long')
  if (reasons.length > 0) {
    const text = reasons.map((r) => REASON_TEXT[r as Exclude<InvalidRowReason, 'column-count'>])
    return { rowNumber, reasons, message: `row ${rowNumber}: ${text.join('; ')}` }
  }

  const given = columns.format === 'chrome' ? get('name').trim() : ''
  const full = given !== '' ? given : fallbackName(uri, username, rowNumber)
  const name = detachString(cut(full, IMPORT_LIMITS.name))
  return {
    rowNumber,
    name,
    nameTruncated: name.length !== full.length,
    uri: detachString(uri),
    username: detachString(username),
    password: detachString(password),
    notes: detachString(notes),
    duplicateKey: duplicateKey({ name, uri, username }),
  }
}

/**
 * An independent copy of `s`, equal to it (lone surrogates included), that keeps no
 * reference to the string it was cut from (ADR-014 §5.4, t_2914ae3d).
 *
 * Every cell the reader returns is a `slice` of the decoded file text, and V8 (like other
 * engines) may represent a slice as a view that points at the whole parent string. One
 * kept cell — a name shown on the report, a failed entry kept for "Retry" — would then
 * keep the WHOLE file alive, every password and note in clear, long after the import.
 * Copying each returned field makes the decoded text garbage as soon as parsing ends;
 * afterwards a kept field only ever holds its own value. JSON is lossless for any string
 * (well-formed `JSON.stringify` escapes lone surrogates), unlike a UTF-8 round trip.
 */
export function detachString(s: string): string {
  return s === '' ? '' : (JSON.parse(JSON.stringify(s)) as string)
}

/** Decodes UTF-8 bytes strictly (ADR-014 §1) and parses them. Throws {@link ImportFileError}. */
export function parseBrowserCsvBytes(bytes: Uint8Array): BrowserCsvParseResult {
  if (bytes.byteLength > IMPORT_LIMITS.maxFileBytes) {
    throw new ImportFileError('file-too-large', FILE_MESSAGES.tooLarge())
  }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new ImportFileError('invalid-utf8', FILE_MESSAGES.invalidUtf8())
  }
  return parseBrowserCsvText(text)
}

/**
 * Reads a picked file (File API) and parses it. The size limit is checked on `file.size`
 * **before** any byte is read (ADR-014 §2). Rejects with {@link ImportFileError}.
 */
export async function parseBrowserCsvFile(file: Blob): Promise<BrowserCsvParseResult> {
  if (file.size > IMPORT_LIMITS.maxFileBytes) {
    throw new ImportFileError('file-too-large', FILE_MESSAGES.tooLarge())
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  return parseBrowserCsvBytes(bytes)
}
