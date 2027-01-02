/**
 * Import plan: what the import screen will create from a parsed browser export
 * (ADR-014 §4 duplicates, §5.3 preview, §6 ids), t_810a63ad.
 *
 * Pure module: no UI, no network, no storage, no logging.
 *
 * - Every valid row gets its resource id (UUID v4) here, when the preview is
 *   built (ADR-014 §6): a retry of the same row reuses it, so the create
 *   helper's 409 /id check can never turn a retry into a duplicate.
 * - A row is a duplicate when its §4 key matches a resource already in the
 *   vault, or an earlier row of the same file. When the vault list could not
 *   be read completely (`listAllPages` → `complete: false`), the vault check is
 *   unavailable (`existing === null`) and only duplicates inside the file are
 *   detected.
 * - {@link previewRows} is the ONLY shape the preview renders: name, username,
 *   uri and row status. It never carries a password or a note (§5.3).
 */

import { duplicateKey, type BrowserCsvParseResult, type ImportRow } from './browserCsv'

export type PlannedStatus = 'new' | 'duplicate-vault' | 'duplicate-file'

/** One valid row with its id and duplicate status. `row` holds the plaintext secrets. */
export interface PlannedEntry {
  /** Resource id, kept across retries (the create helper may replace it after a real collision). */
  idRef: { current: string }
  status: PlannedStatus
  row: ImportRow
}

export interface ImportPlan {
  format: BrowserCsvParseResult['format']
  entries: PlannedEntry[]
  invalid: BrowserCsvParseResult['invalid']
  dataRowCount: number
  /** False when the vault could not be read in full: no duplicate check against it (§4). */
  vaultChecked: boolean
}

/** A preview line: metadata and status only, never a password or a note (§5.3). */
export interface PreviewRow {
  id: string
  rowNumber: number
  name: string
  username: string
  uri: string
  status: PlannedStatus
}

export interface ImportCounts {
  /** Valid rows in the file. */
  valid: number
  invalid: number
  new: number
  duplicateVault: number
  duplicateFile: number
  /** Valid rows whose name was cut at the limit. */
  namesTruncated: number
}

type ExistingResource = { name: string; uri: string | null; username: string | null }

/**
 * Classify every valid row of `parsed`. `existing` is the whole vault, or null
 * when it could not be read completely (vault duplicate check unavailable).
 */
export function buildImportPlan(
  parsed: BrowserCsvParseResult,
  existing: readonly ExistingResource[] | null,
  newId: () => string = () => crypto.randomUUID(),
): ImportPlan {
  const inVault = new Set(existing?.map((r) => duplicateKey(r)) ?? [])
  const inFile = new Set<string>()
  const entries = parsed.rows.map((row): PlannedEntry => {
    const status: PlannedStatus = inVault.has(row.duplicateKey)
      ? 'duplicate-vault'
      : inFile.has(row.duplicateKey)
        ? 'duplicate-file'
        : 'new'
    inFile.add(row.duplicateKey)
    return { idRef: { current: newId() }, status, row }
  })
  return {
    format: parsed.format,
    entries,
    invalid: parsed.invalid,
    dataRowCount: parsed.dataRowCount,
    vaultChecked: existing !== null,
  }
}

export function countPlan(plan: ImportPlan): ImportCounts {
  const counts: ImportCounts = {
    valid: plan.entries.length,
    invalid: plan.invalid.length,
    new: 0,
    duplicateVault: 0,
    duplicateFile: 0,
    namesTruncated: 0,
  }
  for (const entry of plan.entries) {
    if (entry.status === 'new') counts.new += 1
    else if (entry.status === 'duplicate-vault') counts.duplicateVault += 1
    else counts.duplicateFile += 1
    if (entry.row.nameTruncated) counts.namesTruncated += 1
  }
  return counts
}

/** The entries to create: the new ones, plus the duplicates when the user asked for them. */
export function entriesToImport(
  plan: ImportPlan,
  { includeDuplicates }: { includeDuplicates: boolean },
): PlannedEntry[] {
  return includeDuplicates ? [...plan.entries] : plan.entries.filter((e) => e.status === 'new')
}

/** Safe preview lines (allow-listed fields: no password, no note). */
export function previewRows(plan: ImportPlan): PreviewRow[] {
  return plan.entries.map(({ idRef, status, row }) => ({
    id: idRef.current,
    rowNumber: row.rowNumber,
    name: row.name,
    username: row.username,
    uri: row.uri,
    status,
  }))
}
