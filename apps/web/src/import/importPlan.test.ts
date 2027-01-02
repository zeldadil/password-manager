import { describe, expect, it } from 'vitest'
import { parseBrowserCsvText } from './browserCsv'
import { chromeExportCsv, firefoxExportCsv } from './browserCsvFixtures'
import {
  buildImportPlan,
  countPlan,
  entriesToImport,
  previewRows,
  type ImportPlan,
} from './importPlan'

function ids() {
  let n = 0
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
}

const chrome = (entries: Parameters<typeof chromeExportCsv>[0]) =>
  parseBrowserCsvText(chromeExportCsv(entries))

describe('buildImportPlan', () => {
  it('gives every valid row its own UUID when the preview is built (ADR-014 §6)', () => {
    const parsed = chrome([
      { name: 'A', url: 'https://a.example.test', username: 'u1' },
      { name: 'B', url: 'https://b.example.test', username: 'u2' },
    ])
    const plan = buildImportPlan(parsed, [])
    const [a, b] = plan.entries.map((e) => e.idRef.current)
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(b).not.toBe(a)
    expect(plan.vaultChecked).toBe(true)
    expect(plan.format).toBe('chrome')
  })

  it('marks a row whose §4 key is already in the vault as duplicate-vault', () => {
    const parsed = chrome([
      { name: 'Mail', url: 'https://mail.example.test/login', username: 'Alice' },
      { name: 'Other', url: 'https://mail.example.test/login', username: 'bob' },
    ])
    const existing = [{ name: 'x', uri: 'HTTPS://Mail.Example.test:443/', username: 'alice' }]
    const plan = buildImportPlan(parsed, existing, ids())
    expect(plan.entries.map((e) => e.status)).toEqual(['duplicate-vault', 'new'])
  })

  it('marks a later row with the same key as an earlier row of the file as duplicate-file', () => {
    const parsed = chrome([
      { name: 'One', url: 'https://x.example.test/a', username: 'u' },
      { name: 'Two', url: 'https://x.example.test/b', username: 'U' },
      { name: 'Three', url: 'https://x.example.test/c', username: 'u' },
    ])
    const plan = buildImportPlan(parsed, [], ids())
    expect(plan.entries.map((e) => e.status)).toEqual(['new', 'duplicate-file', 'duplicate-file'])
  })

  it('keeps vault-duplicate status for a repeat of a row that is already in the vault', () => {
    const parsed = chrome([
      { name: 'One', url: 'https://y.example.test', username: 'u' },
      { name: 'Two', url: 'https://y.example.test', username: 'u' },
    ])
    const plan = buildImportPlan(parsed, [
      { name: 'v', uri: 'https://y.example.test', username: 'u' },
    ])
    expect(plan.entries.map((e) => e.status)).toEqual(['duplicate-vault', 'duplicate-vault'])
  })

  it('with no vault list (incomplete read) checks only inside the file (ADR-014 §4)', () => {
    const parsed = chrome([
      { name: 'One', url: 'https://z.example.test', username: 'u' },
      { name: 'Two', url: 'https://z.example.test', username: 'u' },
    ])
    const plan = buildImportPlan(parsed, null, ids())
    expect(plan.vaultChecked).toBe(false)
    expect(plan.entries.map((e) => e.status)).toEqual(['new', 'duplicate-file'])
  })

  it('carries the invalid rows and the data row count through', () => {
    const parsed = parseBrowserCsvText(
      firefoxExportCsv([{ url: 'https://f.example.test', username: 'u' }, { password: '' }]),
    )
    const plan = buildImportPlan(parsed, [], ids())
    expect(plan.format).toBe('firefox')
    expect(plan.dataRowCount).toBe(2)
    expect(plan.invalid.map((i) => i.message)).toEqual(['row 2: password empty'])
  })
})

describe('countPlan / entriesToImport', () => {
  function plan(): ImportPlan {
    const parsed = chrome([
      { name: 'New', url: 'https://n.example.test', username: 'u' },
      { name: 'InVault', url: 'https://v.example.test', username: 'u' },
      { name: 'Again', url: 'https://n.example.test', username: 'u' },
      { name: 'N'.repeat(300), url: 'https://long.example.test', username: 'u' },
      { name: 'Bad', password: '' },
    ])
    return buildImportPlan(
      parsed,
      [{ name: 'x', uri: 'https://v.example.test', username: 'u' }],
      ids(),
    )
  }

  it('counts new, vault and file duplicates, invalid rows and cut names', () => {
    expect(countPlan(plan())).toEqual({
      valid: 4,
      invalid: 1,
      new: 2,
      duplicateVault: 1,
      duplicateFile: 1,
      namesTruncated: 1,
    })
  })

  it('skips duplicates by default and imports them too when asked (ADR-014 §4)', () => {
    const p = plan()
    expect(entriesToImport(p, { includeDuplicates: false }).map((e) => e.row.rowNumber)).toEqual([
      1, 4,
    ])
    expect(entriesToImport(p, { includeDuplicates: true }).map((e) => e.row.rowNumber)).toEqual([
      1, 2, 3, 4,
    ])
  })
})

describe('previewRows (ADR-014 §5.3)', () => {
  it('carries name, username, uri and status only — never a password or a note', () => {
    const pw = 'Synth-preview-pw-5m1'
    const note = 'Synth-preview-note-8k3'
    const parsed = chrome([
      { name: 'Site', url: 'https://p.example.test', username: 'me', password: pw, note },
    ])
    const rows = previewRows(buildImportPlan(parsed, [], ids()))
    expect(rows).toEqual([
      {
        id: '00000000-0000-4000-8000-000000000001',
        rowNumber: 1,
        name: 'Site',
        username: 'me',
        uri: 'https://p.example.test',
        status: 'new',
      },
    ])
    expect(JSON.stringify(rows)).not.toContain(pw)
    expect(JSON.stringify(rows)).not.toContain(note)
  })
})
