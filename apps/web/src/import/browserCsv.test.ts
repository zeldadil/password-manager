// jsdom's Blob has no arrayBuffer(); every supported browser has it (and Node's Blob too),
// so the file tests use Node's implementation of the same Web API.
import { Blob as WebBlob } from 'node:buffer'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  CHROME_HEADER,
  FIREFOX_HEADER,
  chromeExportCsv,
  csvField,
  firefoxExportCsv,
  syntheticImportSecret,
} from './browserCsvFixtures'
import {
  IMPORT_LIMITS,
  ImportFileError,
  detachString,
  duplicateKey,
  parseBrowserCsvBytes,
  parseBrowserCsvFile,
  parseBrowserCsvText,
  readCsvRecords,
  type BrowserCsvParseResult,
  type ImportFileErrorCode,
} from './browserCsv'

// ─── helpers ────────────────────────────────────────────────────────────────

function records(text: string): Array<{ fields: string[]; line: number }> {
  const out: Array<{ fields: string[]; line: number }> = []
  readCsvRecords(text, (fields, line) => out.push({ fields, line }))
  return out
}

function fields(text: string): string[][] {
  return records(text).map((r) => r.fields)
}

function fileError(run: () => unknown, code: ImportFileErrorCode): ImportFileError {
  let caught: unknown
  try {
    run()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(ImportFileError)
  const err = caught as ImportFileError
  expect(err.code).toBe(code)
  expect(err.name).toBe('ImportFileError')
  return err
}

/** Every text a caller may show or log: invalid-row messages and the whole invalid list. */
function reportText(result: BrowserCsvParseResult): string {
  return JSON.stringify(result.invalid)
}

const utf8 = (s: string) => new TextEncoder().encode(s)
const MiB = 1024 * 1024

// ─── the limits themselves (ADR-014 §2) ─────────────────────────────────────

describe('IMPORT_LIMITS', () => {
  it('are the ADR-014 §2 values and cannot be changed at run time', () => {
    expect(IMPORT_LIMITS).toEqual({
      maxFileBytes: 5 * MiB,
      maxRows: 5000,
      name: 255,
      username: 255,
      uri: 2048,
      password: 4096,
      note: 10000,
    })
    expect(Object.isFrozen(IMPORT_LIMITS)).toBe(true)
  })
})

// ─── RFC 4180 reader ────────────────────────────────────────────────────────

describe('readCsvRecords — RFC 4180', () => {
  it('splits fields on commas and records on LF', () => {
    expect(fields('a,b,c\nd,e,f')).toEqual([
      ['a', 'b', 'c'],
      ['d', 'e', 'f'],
    ])
  })

  it('accepts CRLF and a lone CR as record ends', () => {
    expect(fields('a,b\r\nc,d\re,f')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
      ['e', 'f'],
    ])
  })

  it('a trailing line break does not make an extra record (LF and CRLF)', () => {
    expect(fields('a,b\n')).toEqual([['a', 'b']])
    expect(fields('a,b\r\n')).toEqual([['a', 'b']])
  })

  it('keeps empty fields, including a trailing one at the end of the file', () => {
    expect(fields(',a,,\n,')).toEqual([
      ['', 'a', '', ''],
      ['', ''],
    ])
  })

  it('reports an empty line as one empty field', () => {
    expect(fields('a\n\nb')).toEqual([['a'], [''], ['b']])
  })

  it('quoted fields keep commas, doubled quotes and line breaks verbatim', () => {
    expect(fields('"a,b","say ""hi""","line1\nline2","crlf1\r\ncrlf2",""')).toEqual([
      ['a,b', 'say "hi"', 'line1\nline2', 'crlf1\r\ncrlf2', ''],
    ])
  })

  it('a field made of one doubled quote is a single quote', () => {
    expect(fields('""""')).toEqual([['"']])
  })

  it('a quoted field may end the file', () => {
    expect(fields('a,"b"')).toEqual([['a', 'b']])
  })

  it('reports the physical line each record starts on, across quoted line breaks', () => {
    const got = records('h1,h2\n"x\ny\r\nz",1\r\nlast,2\rcr,3')
    expect(got.map((r) => r.line)).toEqual([1, 2, 5, 6])
  })

  it('an unterminated quoted field refuses the file, naming the line it opens on', () => {
    const err = fileError(() => records('a,b\nc,"never closed\nd,e\nf,g'), 'unterminated-quote')
    expect(err.line).toBe(2)
    expect(err.message).toBe('Line 2: a quoted field is never closed. The file was not imported.')
  })

  it('an unterminated quote at the very end is still refused (no silent merge)', () => {
    fileError(() => records('a,"'), 'unterminated-quote')
    fileError(() => records('a,"x""'), 'unterminated-quote')
  })

  it('the unterminated error names the opening line even after an escaped quote on a later line', () => {
    const err = fileError(() => records('h\n"x\ny""z\nrest'), 'unterminated-quote')
    expect(err.line).toBe(2)
  })

  it('a quote inside an unquoted field refuses the file', () => {
    const err = fileError(() => records('a,b\nc,d"e'), 'misplaced-quote')
    expect(err.line).toBe(2)
    expect(err.message).toBe('Line 2: a double quote is misplaced. The file was not imported.')
  })

  it('text right after a closing quote refuses the file, with the line of the quote', () => {
    const err = fileError(() => records('a\n"x\ny"z,b'), 'misplaced-quote')
    expect(err.line).toBe(3)
  })

  it('a closing quote followed by CR, LF or a comma is fine', () => {
    expect(fields('"a"\r\n"b"\n"c",d')).toEqual([['a'], ['b'], ['c', 'd']])
  })

  it('stops at the first error thrown by the callback (early abort)', () => {
    const seen: string[][] = []
    expect(() =>
      readCsvRecords('1\n2\n3\n"unterminated', (f) => {
        seen.push(f)
        if (seen.length === 2) throw new Error('stop')
      }),
    ).toThrow('stop')
    expect(seen).toEqual([['1'], ['2']])
  })
})

// ─── format detection (ADR-014 §1) ──────────────────────────────────────────

describe('parseBrowserCsvText — format detection', () => {
  it('detects a Chrome export', () => {
    expect(parseBrowserCsvText(`${CHROME_HEADER}\n`).format).toBe('chrome')
  })

  it('detects a Firefox export', () => {
    expect(parseBrowserCsvText(`${FIREFOX_HEADER}\r\n`).format).toBe('firefox')
  })

  it('column order does not matter and extra columns are ignored', () => {
    const chrome = parseBrowserCsvText(
      'extra,password,username,url,name\nx,pw,u,https://a.example.test,N\n',
    )
    expect(chrome.format).toBe('chrome')
    expect(chrome.rows[0]).toMatchObject({
      name: 'N',
      uri: 'https://a.example.test',
      username: 'u',
      password: 'pw',
    })

    const firefox = parseBrowserCsvText(
      'formActionOrigin,httpRealm,password,username,url,newColumn\n,,pw,u,https://b.example.test,x\n',
    )
    expect(firefox.format).toBe('firefox')
    expect(firefox.rows[0]).toMatchObject({
      uri: 'https://b.example.test',
      username: 'u',
      password: 'pw',
    })
  })

  it('strips a UTF-8 BOM before reading the header', () => {
    expect(parseBrowserCsvText(`\uFEFF${CHROME_HEADER}\n`).format).toBe('chrome')
  })

  it('column names are case-sensitive', () => {
    fileError(() => parseBrowserCsvText('Name,URL,Username,Password\n'), 'unknown-format')
    fileError(
      () => parseBrowserCsvText('url,username,password,httprealm,formActionOrigin\n'),
      'unknown-format',
    )
  })

  it('a Chrome-like header with httpRealm (but no formActionOrigin) is neither format', () => {
    fileError(() => parseBrowserCsvText('name,url,username,password,httpRealm\n'), 'unknown-format')
  })

  it('each Firefox column is required', () => {
    for (const drop of ['url', 'username', 'password', 'httpRealm', 'formActionOrigin']) {
      const header = ['url', 'username', 'password', 'httpRealm', 'formActionOrigin'].filter(
        (c) => c !== drop,
      )
      fileError(() => parseBrowserCsvText(`${header.join(',')}\n`), 'unknown-format')
    }
  })

  it('each Chrome column is required', () => {
    for (const drop of ['name', 'url', 'username', 'password']) {
      const header = ['name', 'url', 'username', 'password', 'note'].filter((c) => c !== drop)
      fileError(() => parseBrowserCsvText(`${header.join(',')}\n`), 'unknown-format')
    }
  })

  it('an unknown header names both supported formats', () => {
    const err = fileError(() => parseBrowserCsvText('title,login,secret\n'), 'unknown-format')
    expect(err.message).toBe(
      'This file is not a Firefox or Chrome password export. Supported headers: Firefox (url, username, password, httpRealm, formActionOrigin) and Chrome (name, url, username, password).',
    )
  })

  it('an empty file or a blank first line is an unknown format', () => {
    fileError(() => parseBrowserCsvText(''), 'unknown-format')
    fileError(() => parseBrowserCsvText('\uFEFF'), 'unknown-format')
    fileError(() => parseBrowserCsvText(`\n${CHROME_HEADER}\n`), 'unknown-format')
  })

  it('a column the import reads, named twice, refuses the file', () => {
    const err = fileError(
      () => parseBrowserCsvText('name,url,username,password,password\n'),
      'duplicate-column',
    )
    expect(err.message).toBe(
      'The header has the column "password" more than once. The file was not imported.',
    )
    fileError(
      () => parseBrowserCsvText('name,url,username,password,note,note\n'),
      'duplicate-column',
    )
    fileError(
      () => parseBrowserCsvText('url,username,password,httpRealm,formActionOrigin,url\n'),
      'duplicate-column',
    )
  })

  it('a repeated column the import does not read is ignored', () => {
    const r = parseBrowserCsvText('name,url,username,password,x,x\nN,,u,pw,1,2\n')
    expect(r.rows).toHaveLength(1)
    // Firefox does not read `name`/`note`, so repeating them is harmless there.
    const f = parseBrowserCsvText(
      'url,username,password,httpRealm,formActionOrigin,note,note\n,u,pw,,,a,b\n',
    )
    expect(f.rows[0].notes).toBe('')
  })

  it('a header-only file has no rows', () => {
    expect(parseBrowserCsvText(CHROME_HEADER)).toEqual({
      format: 'chrome',
      rows: [],
      invalid: [],
      dataRowCount: 0,
    })
  })
})

// ─── Chrome mapping ─────────────────────────────────────────────────────────

describe('parseBrowserCsvText — Chrome mapping', () => {
  it('maps name, url, username, password and note; note goes to `notes`, never to a description', () => {
    const sample = syntheticImportSecret()
    const note = 'recovery codes:\n1111-2222\r\n3333-4444'
    const csv = chromeExportCsv([
      {
        name: 'Mail',
        url: 'https://mail.example.test/login',
        username: 'alice@example.test',
        password: sample,
        note,
      },
    ])
    const { rows, invalid, dataRowCount } = parseBrowserCsvText(csv)
    expect(invalid).toEqual([])
    expect(dataRowCount).toBe(1)
    expect(rows).toEqual([
      {
        rowNumber: 1,
        name: 'Mail',
        nameTruncated: false,
        uri: 'https://mail.example.test/login',
        username: 'alice@example.test',
        password: sample,
        notes: note,
        duplicateKey: duplicateKey({
          name: 'Mail',
          uri: 'https://mail.example.test/login',
          username: 'alice@example.test',
        }),
      },
    ])
    expect(rows[0]).not.toHaveProperty('description')
  })

  it('trims name and uri; keeps username, password and note verbatim', () => {
    const csv = chromeExportCsv([
      {
        name: '  Padded  ',
        url: '  https://pad.example.test/  ',
        username: ' u ',
        password: ' p w ',
        note: '  n  ',
      },
    ])
    expect(parseBrowserCsvText(csv).rows[0]).toMatchObject({
      name: 'Padded',
      uri: 'https://pad.example.test/',
      username: ' u ',
      password: ' p w ',
      notes: '  n  ',
    })
  })

  it('a missing note column gives empty notes', () => {
    const r = parseBrowserCsvText('name,url,username,password\nN,,u,pw\n')
    expect(r.rows[0].notes).toBe('')
  })

  it('a whitespace-only password is kept (only an empty password is invalid)', () => {
    const r = parseBrowserCsvText(chromeExportCsv([{ name: 'N', password: '   ' }]))
    expect(r.rows[0].password).toBe('   ')
  })

  it('works with CRLF line ends and a BOM', () => {
    const csv = `\uFEFF${chromeExportCsv([{ name: 'A' }, { name: 'B', note: 'two\r\nlines' }], '\r\n')}`
    const r = parseBrowserCsvText(csv)
    expect(r.rows.map((x) => x.name)).toEqual(['A', 'B'])
    expect(r.rows[1].notes).toBe('two\r\nlines')
  })
})

// ─── Firefox mapping ────────────────────────────────────────────────────────

describe('parseBrowserCsvText — Firefox mapping', () => {
  it('maps url, username and password; derives the name from the host', () => {
    const sample = syntheticImportSecret()
    const csv = firefoxExportCsv([
      {
        url: 'https://www.wiki.example.test',
        username: 'dave@example.test',
        password: sample,
        formActionOrigin: 'https://www.wiki.example.test',
      },
    ])
    const { format, rows, invalid } = parseBrowserCsvText(csv)
    expect(format).toBe('firefox')
    expect(invalid).toEqual([])
    expect(rows).toEqual([
      {
        rowNumber: 1,
        name: 'wiki.example.test',
        nameTruncated: false,
        uri: 'https://www.wiki.example.test',
        username: 'dave@example.test',
        password: sample,
        notes: '',
        duplicateKey: duplicateKey({
          name: 'wiki.example.test',
          uri: 'https://www.wiki.example.test',
          username: 'dave@example.test',
        }),
      },
    ])
  })

  it('ignores a `name` column: the name still comes from the url', () => {
    const r = parseBrowserCsvText(
      'name,url,username,password,httpRealm,formActionOrigin\nGiven,https://h.example.test,u,pw,,\n',
    )
    expect(r.format).toBe('firefox')
    expect(r.rows[0].name).toBe('h.example.test')
  })

  it('the host excludes the port, the path and the user info', () => {
    const r = parseBrowserCsvText(
      firefoxExportCsv([{ url: 'https://user:pw@Intranet.Example.TEST:8080/path?q=1' }]),
    )
    expect(r.rows[0].name).toBe('intranet.example.test')
  })
})

// ─── name fallback (ADR-014 §2) ─────────────────────────────────────────────

describe('parseBrowserCsvText — name fallback', () => {
  const nameOf = (entry: Parameters<typeof chromeExportCsv>[0][number]) =>
    parseBrowserCsvText(chromeExportCsv([entry])).rows[0].name

  it('a blank Chrome name falls back to the host without a leading www.', () => {
    expect(nameOf({ name: '', url: 'https://www.shop.example.test:8443/cart' })).toBe(
      'shop.example.test',
    )
    expect(nameOf({ name: '   ', url: 'http://plain.example.test/' })).toBe('plain.example.test')
  })

  it('only a leading "www." is removed', () => {
    expect(nameOf({ url: 'https://wwwx.example.test/' })).toBe('wwwx.example.test')
    expect(nameOf({ url: 'https://a.www.example.test/' })).toBe('a.www.example.test')
  })

  it('a url without a real host (non-special scheme, file:, not a URL) gives the raw (trimmed) url', () => {
    expect(nameOf({ url: ' android://hash@bank.example.test/ ' })).toBe(
      'android://hash@bank.example.test/',
    )
    expect(nameOf({ url: 'not a url' })).toBe('not a url')
    expect(nameOf({ url: 'file:///home/x' })).toBe('file:///home/x')
    expect(nameOf({ url: 'mailto:a@example.test' })).toBe('mailto:a@example.test')
  })

  it('every WHATWG special scheme with a host gives its host', () => {
    expect(nameOf({ url: 'ftp://www.files.example.test/' })).toBe('files.example.test')
    expect(nameOf({ url: 'ws://ws.example.test/' })).toBe('ws.example.test')
    expect(nameOf({ url: 'wss://wss.example.test/' })).toBe('wss.example.test')
  })

  it('a host that is only "www." falls back to the raw url', () => {
    expect(nameOf({ url: 'https://www./' })).toBe('https://www./')
  })

  it('no url: the (trimmed) username', () => {
    expect(nameOf({ url: '', username: '  admin  ' })).toBe('admin')
  })

  it('no url and no username: "Imported login <row number>"', () => {
    const r = parseBrowserCsvText(
      chromeExportCsv([{ name: 'first', username: 'u' }, { username: '   ' }, { username: '' }]),
    )
    expect(r.rows.map((x) => x.name)).toEqual(['first', 'Imported login 2', 'Imported login 3'])
  })

  it('a name over 255 characters is cut and flagged; the row stays valid', () => {
    const r = parseBrowserCsvText(
      chromeExportCsv([{ name: 'n'.repeat(300) }, { name: 'e'.repeat(255) }]),
    )
    expect(r.invalid).toEqual([])
    expect(r.rows[0].name).toBe('n'.repeat(255))
    expect(r.rows[0].nameTruncated).toBe(true)
    expect(r.rows[1].name).toBe('e'.repeat(255))
    expect(r.rows[1].nameTruncated).toBe(false)
  })

  it('a derived name over 255 characters is cut too', () => {
    const url = `android://${'h'.repeat(400)}@app.example.test/`
    const row = parseBrowserCsvText(chromeExportCsv([{ url }])).rows[0]
    expect(row.name).toBe(url.slice(0, 255))
    expect(row.nameTruncated).toBe(true)
  })

  it('the cut never splits a surrogate pair', () => {
    const name = `${'a'.repeat(254)}😀tail`
    const row = parseBrowserCsvText(chromeExportCsv([{ name }])).rows[0]
    expect(row.name).toBe('a'.repeat(254))
    expect(row.nameTruncated).toBe(true)
    const exact = `${'a'.repeat(253)}😀tail`
    expect(parseBrowserCsvText(chromeExportCsv([{ name: exact }])).rows[0].name).toBe(
      `${'a'.repeat(253)}😀`,
    )
  })

  it('the duplicate key uses the name as stored (cut)', () => {
    const row = parseBrowserCsvText(chromeExportCsv([{ name: 'k'.repeat(300) }])).rows[0]
    expect(row.duplicateKey).toBe(duplicateKey({ name: 'k'.repeat(255), uri: '', username: '' }))
  })
})

// ─── row validation (ADR-014 §2) ────────────────────────────────────────────

describe('parseBrowserCsvText — invalid rows', () => {
  it('an empty password is invalid, reported by row number and reason', () => {
    const r = parseBrowserCsvText(chromeExportCsv([{ name: 'ok' }, { name: 'bad', password: '' }]))
    expect(r.rows.map((x) => x.rowNumber)).toEqual([1])
    expect(r.invalid).toEqual([
      { rowNumber: 2, reasons: ['password-empty'], message: 'row 2: password empty' },
    ])
    expect(r.dataRowCount).toBe(2)
  })

  it('each field limit: at the limit is valid, one over is invalid', () => {
    const cases = [
      [
        'username',
        { username: 'u'.repeat(255) },
        { username: 'u'.repeat(256) },
        'username-too-long',
        'username longer than 255 characters',
      ],
      [
        'uri',
        { url: `https://x.example.test/${'p'.repeat(2048 - 23)}` },
        { url: `https://x.example.test/${'p'.repeat(2049 - 23)}` },
        'uri-too-long',
        'URL longer than 2,048 characters',
      ],
      [
        'password',
        { password: 'p'.repeat(4096) },
        { password: 'p'.repeat(4097) },
        'password-too-long',
        'password longer than 4,096 characters',
      ],
      [
        'note',
        { note: 'n'.repeat(10000) },
        { note: 'n'.repeat(10001) },
        'note-too-long',
        'note longer than 10,000 characters',
      ],
    ] as const
    for (const [label, atLimit, over, reason, text] of cases) {
      const r = parseBrowserCsvText(
        chromeExportCsv([
          { name: 'a', ...atLimit },
          { name: 'b', ...over },
        ]),
      )
      expect(
        r.rows.map((x) => x.name),
        label,
      ).toEqual(['a'])
      expect(r.invalid, label).toEqual([
        { rowNumber: 2, reasons: [reason], message: `row 2: ${text}` },
      ])
    }
  })

  it('the uri limit applies to the trimmed value', () => {
    const url = `  https://x.example.test/${'p'.repeat(2048 - 23)}  `
    expect(parseBrowserCsvText(chromeExportCsv([{ url }])).rows).toHaveLength(1)
  })

  it('Firefox has no note: a `note` column there is not read nor checked', () => {
    const r = parseBrowserCsvText(
      `url,username,password,httpRealm,formActionOrigin,note\n,u,pw,,,${'n'.repeat(10001)}\n`,
    )
    expect(r.invalid).toEqual([])
    expect(r.rows[0].notes).toBe('')
  })

  it('lists every reason of a row', () => {
    const r = parseBrowserCsvText(
      chromeExportCsv([
        {
          username: 'u'.repeat(256),
          password: '',
          url: `https://x.example.test/${'p'.repeat(3000)}`,
          note: 'n'.repeat(10001),
        },
      ]),
    )
    expect(r.invalid).toEqual([
      {
        rowNumber: 1,
        reasons: ['password-empty', 'username-too-long', 'uri-too-long', 'note-too-long'],
        message:
          'row 1: password empty; username longer than 255 characters; URL longer than 2,048 characters; note longer than 10,000 characters',
      },
    ])
  })

  it('a row with too few or too many columns is skipped (values may have shifted)', () => {
    const r = parseBrowserCsvText(
      `${CHROME_HEADER}\nN,https://a.example.test,u,pw,note\nshort,row\nlong,,u,pw,,extra\n`,
    )
    expect(r.rows.map((x) => x.rowNumber)).toEqual([1])
    expect(r.invalid).toEqual([
      { rowNumber: 2, reasons: ['column-count'], message: 'row 2: expected 5 columns, found 2' },
      { rowNumber: 3, reasons: ['column-count'], message: 'row 3: expected 5 columns, found 6' },
    ])
  })

  it('blank lines are skipped and do not take a row number', () => {
    const r = parseBrowserCsvText(`${CHROME_HEADER}\n\nA,,u,pw,\r\n\r\nB,,u,,\n\n`)
    expect(r.rows.map((x) => [x.rowNumber, x.name])).toEqual([[1, 'A']])
    expect(r.invalid.map((x) => x.rowNumber)).toEqual([2])
    expect(r.dataRowCount).toBe(2)
  })

  it('reports never contain a password, a note, a username or the row', () => {
    const sample = syntheticImportSecret()
    const noteMarker = `note-${syntheticImportSecret()}`
    const userMarker = `user-${syntheticImportSecret()}`
    const csv = chromeExportCsv([
      { name: 'a', username: userMarker, password: sample.repeat(200), note: noteMarker },
      { name: 'b', username: userMarker, password: sample, note: noteMarker.repeat(500) },
      {
        name: 'c',
        username: `${userMarker}${'u'.repeat(300)}`,
        password: sample,
        note: noteMarker,
      },
    ]).concat(`${sample},${noteMarker}\n`)
    const r = parseBrowserCsvText(csv)
    expect(r.invalid.map((x) => x.rowNumber)).toEqual([1, 2, 3, 4])
    const text = reportText(r)
    for (const marker of [sample, noteMarker, userMarker, 'test-secret-'])
      expect(text).not.toContain(marker)
    for (const row of r.invalid) expect(row.message).toMatch(/^row \d+: [a-zA-Z ,;0-9]+$/)
  })
})

// ─── hostile files ──────────────────────────────────────────────────────────

describe('parseBrowserCsvText — hostile input', () => {
  it('formula-looking values (=, +, -, @) are kept exactly, as text', () => {
    const values = [
      '=HYPERLINK("https://evil.example.test","x")',
      '+SUM(A1:A2)',
      '-2+3',
      '@cmd|/C calc',
      '=1+1',
    ]
    const csv = chromeExportCsv(values.map((v) => ({ name: v, username: v, password: v, note: v })))
    const r = parseBrowserCsvText(csv)
    expect(r.invalid).toEqual([])
    for (const [i, v] of values.entries()) {
      expect(r.rows[i]).toMatchObject({ name: v, username: v, password: v, notes: v })
    }
    const f = parseBrowserCsvText(
      firefoxExportCsv([{ url: '=cmd', username: '@u', password: '-p' }]),
    )
    expect(f.rows[0]).toMatchObject({ name: '=cmd', uri: '=cmd', username: '@u', password: '-p' })
  })

  it('a huge quoted password (~4.9 MiB) is an invalid row with a short message, parsed quickly', () => {
    const sample = syntheticImportSecret()
    // A comma and a doubled quote in every chunk force the quoted, escaped path.
    const chunk = `${sample},"`
    const huge = chunk.repeat(Math.floor((4.9 * MiB) / chunk.length))
    const csv = chromeExportCsv([{ name: 'big', password: huge }, { name: 'ok' }])
    expect(csv.startsWith(`${CHROME_HEADER}\nbig,,,"${sample},""`)).toBe(true)
    const started = performance.now()
    const r = parseBrowserCsvText(csv)
    expect(performance.now() - started).toBeLessThan(5000)
    expect(r.rows.map((x) => x.name)).toEqual(['ok'])
    expect(r.invalid).toEqual([
      {
        rowNumber: 1,
        reasons: ['password-too-long'],
        message: 'row 1: password longer than 4,096 characters',
      },
    ])
  })

  it('a huge unquoted line is read without error', () => {
    const r = parseBrowserCsvText(`${CHROME_HEADER}\nN,,${'u'.repeat(4 * MiB)},pw,\n`)
    expect(r.invalid[0].reasons).toEqual(['username-too-long'])
  })

  it('CSV syntax errors (unterminated or misplaced quote) do not echo the file content', () => {
    const sample = syntheticImportSecret()
    const err = fileError(
      () => parseBrowserCsvText(`${CHROME_HEADER}\nN,,u,"${sample}\n`),
      'unterminated-quote',
    )
    // Not even a fragment: the random part of the secret, nor its fixed prefix.
    const fragments = [sample, 'test-secret', sample.slice(12, 20)]
    for (const f of fragments) expect(err.message).not.toContain(f)
    const bad = fileError(
      () => parseBrowserCsvText(`${CHROME_HEADER}\nN,,u,${sample}"x,\n`),
      'misplaced-quote',
    )
    for (const f of fragments) expect(bad.message).not.toContain(f)
  })

  it('non-ASCII text survives', () => {
    const r = parseBrowserCsvText(
      chromeExportCsv([{ name: 'Café 😀', username: 'éè', password: 'пароль' }]),
    )
    expect(r.rows[0]).toMatchObject({ name: 'Café 😀', username: 'éè', password: 'пароль' })
  })
})

// ─── row limit (ADR-014 §2: 5,000 data rows, counted while parsing) ─────────

describe('parseBrowserCsvText — row limit', () => {
  const many = (n: number) => `${CHROME_HEADER}\n${'N,,u,pw,\n'.repeat(n)}`

  it('accepts exactly 5,000 data rows', () => {
    const r = parseBrowserCsvText(many(5000))
    expect(r.rows).toHaveLength(5000)
    expect(r.rows[4999].rowNumber).toBe(5000)
  })

  it('refuses 5,001 rows with the limit shown', () => {
    const err = fileError(() => parseBrowserCsvText(many(5001)), 'too-many-rows')
    expect(err.message).toBe(
      'The file has more than 5,000 entries. The limit is 5,000 entries per import.',
    )
  })

  it('invalid rows count toward the limit', () => {
    fileError(() => parseBrowserCsvText(`${many(5000)}N,,u,,\n`), 'too-many-rows')
  })

  it('counts rows, not lines: 5,000 rows with multi-line notes are accepted', () => {
    const r = parseBrowserCsvText(`${CHROME_HEADER}\n${'N,,u,pw,"a\nb\nc"\n'.repeat(5000)}`)
    expect(r.rows).toHaveLength(5000)
    expect(r.rows[0].notes).toBe('a\nb\nc')
  })

  it('blank lines do not count toward the limit', () => {
    expect(parseBrowserCsvText(`${many(5000)}\n\n\n`).rows).toHaveLength(5000)
  })

  it('stops at row 5,001 while parsing: a later syntax error is never reached', () => {
    fileError(() => parseBrowserCsvText(`${many(5001)}N,,u,"unterminated\n`), 'too-many-rows')
  })
})

// ─── bytes and files: size limit, strict UTF-8 ──────────────────────────────

describe('parseBrowserCsvBytes', () => {
  it('decodes UTF-8 and drops a BOM', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8(chromeExportCsv([{ name: 'Café' }]))])
    const r = parseBrowserCsvBytes(bytes)
    expect(r.format).toBe('chrome')
    expect(r.rows[0].name).toBe('Café')
  })

  it('refuses invalid UTF-8 as a whole file', () => {
    const good = utf8(chromeExportCsv([{ name: 'x' }]))
    const bytes = new Uint8Array([...good.slice(0, 40), 0xff, ...good.slice(40)])
    const err = fileError(() => parseBrowserCsvBytes(bytes), 'invalid-utf8')
    expect(err.message).toBe('The file is not valid UTF-8 text. Export it again from the browser.')
    // A truncated multi-byte sequence at the end is invalid too (fatal, not replaced).
    fileError(
      () => parseBrowserCsvBytes(new Uint8Array([...utf8(CHROME_HEADER), 0x0a, 0xc3])),
      'invalid-utf8',
    )
  })

  it('accepts exactly 5 MiB and refuses one byte more', () => {
    const header = `${CHROME_HEADER}\n`
    const exact = utf8(header + '\n'.repeat(5 * MiB - header.length))
    expect(exact.byteLength).toBe(5 * MiB)
    expect(parseBrowserCsvBytes(exact).dataRowCount).toBe(0)
    const over = new Uint8Array(5 * MiB + 1)
    const err = fileError(() => parseBrowserCsvBytes(over), 'file-too-large')
    expect(err.message).toBe('The file is too large. The limit is 5 MiB.')
  })
})

describe('parseBrowserCsvFile', () => {
  it('reads a picked file and parses it', async () => {
    const sample = syntheticImportSecret()
    const file = new WebBlob(
      [firefoxExportCsv([{ url: 'https://f.example.test', username: 'u', password: sample }])],
      {
        type: 'text/csv',
      },
    ) as unknown as Blob
    const r = await parseBrowserCsvFile(file)
    expect(r.format).toBe('firefox')
    expect(r.rows[0]).toMatchObject({ name: 'f.example.test', password: sample })
  })

  it('refuses a file over 5 MiB before reading a single byte', async () => {
    const arrayBuffer = vi.fn()
    const fake = { size: 5 * MiB + 1, arrayBuffer } as unknown as Blob
    await expect(parseBrowserCsvFile(fake)).rejects.toMatchObject({ code: 'file-too-large' })
    expect(arrayBuffer).not.toHaveBeenCalled()
  })

  it('rejects invalid UTF-8 and CSV errors as ImportFileError', async () => {
    const blob = (part: Uint8Array | string) => new WebBlob([part]) as unknown as Blob
    await expect(parseBrowserCsvFile(blob(new Uint8Array([0xff])))).rejects.toMatchObject({
      code: 'invalid-utf8',
    })
    await expect(parseBrowserCsvFile(blob(`${CHROME_HEADER}\n"x`))).rejects.toBeInstanceOf(
      ImportFileError,
    )
  })
})

// ─── detached fields (ADR-014 §5.4) ─────────────────────────────────────────

describe('detachString — ADR-014 §5.4 (t_2914ae3d)', () => {
  // Whether the copy shares memory with its source cannot be observed from JS: the
  // Chromium heap-snapshot E2E (tests/e2e/web/import-memory.spec.ts) pins that. Here: the
  // copy is always EQUAL to its source, so detaching never changes an imported value.
  it.each([
    ['empty', ''],
    ['ascii', 'p@ss,w"o\\rd'],
    ['controls and line breaks', 'a\u0000b\tc\r\nd\u2028e\u2029f'],
    ['non-BMP (pairs)', 'clé 🔑 日本'],
    ['lone high surrogate', 'x\ud83dy'],
    ['lone low surrogate', '\udc00end'],
    ['JSON-looking text', '{"a":[1,"\\u0041"]}'],
  ])('%s: equal to its source', (_label, value) => {
    expect(detachString(value)).toBe(value)
    expect(detachString(value).length).toBe(value.length)
  })

  it('a slice of a larger text comes back as the slice only', () => {
    const text = `head,${syntheticImportSecret()},tail`
    const cell = text.slice(5, text.length - 5)
    expect(detachString(cell)).toBe(cell)
  })

  it('every field of a parsed row keeps its exact value (Chrome and Firefox)', () => {
    const sample = syntheticImportSecret()
    const chrome = parseBrowserCsvText(
      chromeExportCsv([
        {
          name: ' N\ud800 ',
          url: ' https://a.example.test/x ',
          username: 'u"1',
          password: sample,
          note: 'n\r\no',
        },
      ]),
    ).rows[0]
    expect(chrome).toMatchObject({
      name: 'N\ud800',
      uri: 'https://a.example.test/x',
      username: 'u"1',
      password: sample,
      notes: 'n\r\no',
    })
    const firefox = parseBrowserCsvText(
      firefoxExportCsv([
        { url: 'https://www.b.example.test', username: 'v', password: `q"${sample}` },
      ]),
    ).rows[0]
    expect(firefox).toMatchObject({
      name: 'b.example.test',
      uri: 'https://www.b.example.test',
      username: 'v',
      password: `q"${sample}`,
      notes: '',
    })
  })
})

// ─── duplicate key (ADR-014 §4) ─────────────────────────────────────────────

describe('duplicateKey', () => {
  const key = (uri: string | null, username: string | null, name = 'n') =>
    duplicateKey({ name, uri, username })

  it('uses the normalised origin: scheme and host lower-cased, path ignored, default port dropped', () => {
    expect(key('HTTPS://Login.Example.TEST:443/a?b#c', 'u')).toBe(
      key('https://login.example.test/other', 'u'),
    )
    expect(key('http://login.example.test:80/', 'u')).toBe(key('http://login.example.test', 'u'))
    expect(key('https://login.example.test', 'u')).toBe('["https://login.example.test","u"]')
  })

  it('scheme, host and a non-default port tell entries apart', () => {
    expect(key('https://a.example.test', 'u')).not.toBe(key('http://a.example.test', 'u'))
    expect(key('https://a.example.test', 'u')).not.toBe(key('https://b.example.test', 'u'))
    expect(key('https://a.example.test:8443', 'u')).not.toBe(key('https://a.example.test', 'u'))
  })

  it('compares the username case-insensitively, and only it with the origin', () => {
    expect(key('https://a.example.test', 'Alice@Example.TEST')).toBe(
      key('https://a.example.test', 'alice@example.test'),
    )
    expect(key('https://a.example.test', 'alice')).not.toBe(key('https://a.example.test', 'bob'))
    expect(key('https://a.example.test', 'u', 'one name')).toBe(
      key('https://a.example.test', 'u', 'other name'),
    )
  })

  it('a uri that is not a URL, or has no origin, is used raw', () => {
    expect(key('not a url', 'u')).toBe('["not a url","u"]')
    expect(key('android://hash@app.example.test/', 'u')).toBe(
      '["android://hash@app.example.test/","u"]',
    )
    expect(key('Not A Url', 'u')).not.toBe(key('not a url', 'u'))
  })

  it('adds the name only when uri and username are both empty', () => {
    expect(key('', '', 'Router')).toBe('["","","Router"]')
    expect(key('', '', 'Router')).not.toBe(key('', '', 'Printer'))
    expect(key('', 'admin', 'Router')).toBe(key('', 'admin', 'Printer'))
    expect(key('https://a.example.test', '', 'Router')).toBe(
      key('https://a.example.test', '', 'Printer'),
    )
  })

  it('a missing uri or username of an existing resource (null) equals an empty one', () => {
    expect(key(null, null, 'Router')).toBe(key('', '', 'Router'))
    expect(duplicateKey({ name: 'x', uri: undefined, username: undefined })).toBe(key('', '', 'x'))
  })

  it('rows of one file that match get the same key', () => {
    const r = parseBrowserCsvText(
      chromeExportCsv([
        { name: 'one', url: 'https://www.dup.example.test/login', username: 'Me' },
        { name: 'two', url: '  https://WWW.dup.example.test:443/other  ', username: 'me' },
        { name: 'three', url: 'https://www.dup.example.test/', username: 'someone-else' },
      ]),
    )
    expect(r.rows[0].duplicateKey).toBe(r.rows[1].duplicateKey)
    expect(r.rows[2].duplicateKey).not.toBe(r.rows[0].duplicateKey)
  })
})

// ─── the fixture builders themselves ────────────────────────────────────────

describe('synthetic CSV fixtures', () => {
  it('generate a fresh test secret per call', () => {
    const a = syntheticImportSecret()
    expect(a).toMatch(/^test-secret-[0-9a-f]{32}$/)
    expect(syntheticImportSecret()).not.toBe(a)
  })

  it('quote like the browsers', () => {
    expect(csvField('plain')).toBe('plain')
    expect(csvField('a,b')).toBe('"a,b"')
    expect(csvField('q"q')).toBe('"q""q"')
    expect(csvField('x', true)).toBe('"x"')
  })

  it('are imported by test files only, never by application code', () => {
    const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..')
    const files: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const p = join(dir, entry)
        if (statSync(p).isDirectory()) walk(p)
        else if (/\.(ts|tsx)$/.test(entry)) files.push(p)
      }
    }
    walk(srcDir)
    const importers = files.filter((f) =>
      /['"][./]*[^'"]*browserCsvFixtures(\.ts)?['"]/.test(readFileSync(f, 'utf8')),
    )
    // Non-vacuous: this very file is found as an importer.
    expect(importers.some((f) => f.endsWith(join('import', 'browserCsv.test.ts')))).toBe(true)
    expect(importers.filter((f) => !/\.test\.tsx?$/.test(f))).toEqual([])
  })
})
