/**
 * User-facing texts of the browser import screen (ADR-014), t_810a63ad. Shared
 * by the screen, the "import stopped" notice and their tests. None of them can
 * carry a password or a note: they take counts, row numbers and metadata only.
 */

import { IMPORT_LIMITS } from './browserCsv'

const n = (count: number) => count.toLocaleString('en-US')
const plural = (count: number, one: string, many: string) =>
  `${n(count)} ${count === 1 ? one : many}`

export const IMPORT_MESSAGES = {
  intro:
    'Import the logins you exported from Firefox or Chrome as a CSV file. The file is read in this browser, and each password is encrypted here before anything is sent.',
  fileLabel: 'CSV file exported from Firefox or Chrome',
  fileHint: `Up to ${n(IMPORT_LIMITS.maxRows)} entries and ${IMPORT_LIMITS.maxFileBytes / (1024 * 1024)} MiB.`,
  readFailed: 'The file could not be read. Pick it again.',
  checking: 'Checking your vault for duplicates…',
  checkFailed: 'Your vault could not be read to check for duplicates. Nothing was imported.',
  noKey: 'Unlock your vault to import passwords.',
  formatChrome: 'Chrome',
  formatFirefox: 'Firefox',
  vaultIncomplete: `Your vault has more than ${n(IMPORT_LIMITS.maxRows)} entries, so this file cannot be checked against it for duplicates. Duplicates inside the file are still detected.`,
  includeDuplicates: 'Import duplicates too',
  skipVaultCheck: 'Import without checking for duplicates in my vault',
  duplicatesNeverUpdate: 'Existing entries are never changed.',
  nothingToImport: 'There is nothing to import from this file.',
  folderLabel: 'Destination folder',
  folderRoot: 'Vault root (no folder)',
  importButton: (count: number) => `Import ${plural(count, 'entry', 'entries')}`,
  progressLabel: 'Import progress',
  progress: (created: number, total: number, failed: number) =>
    `${n(created)} of ${n(total)} imported` +
    (failed > 0 ? `, ${plural(failed, 'failure', 'failures')}` : '') +
    '.',
  stop: 'Stop the import',
  finishedHeading: 'Import finished',
  stoppedHeading: 'Import stopped',
  imported: (count: number) => `${plural(count, 'entry', 'entries')} imported.`,
  notStarted: (count: number) => `${plural(count, 'entry was', 'entries were')} not imported.`,
  rerun: 'Run the import again with the same file: entries already in your vault are skipped.',
  rerunUnchecked: `Run the import again with the same file: entries already in your vault are skipped, unless your vault holds more than ${n(IMPORT_LIMITS.maxRows)} entries, because duplicates cannot be checked then.`,
  failedIntro: (count: number) =>
    `${plural(count, 'entry', 'entries')} could not be imported. Retrying is safe: an entry that already reached the server is not created twice.`,
  retryFailed: (count: number) => `Retry the ${plural(count, 'failed entry', 'failed entries')}`,
  failureReason: (status: number | null) =>
    status === null ? 'no answer from the server' : `server answered ${status}`,
  skippedDuplicates: (count: number) => `${plural(count, 'duplicate', 'duplicates')} skipped`,
  invalidRows: (count: number) => `${plural(count, 'invalid row', 'invalid rows')} skipped`,
  notesStored: (count: number) =>
    `${plural(count, 'note was', 'notes were')} stored encrypted with ${count === 1 ? 'its entry' : 'their entries'}. Notes will be visible in a later version.`,
  deleteCsvTitle: 'Delete the CSV file now.',
  deleteCsv:
    'It still holds every password in clear text. Delete it, then empty the trash. Do not email it or keep it in cloud storage.',
  stoppedNotice: (imported: number, planned: number) =>
    `Your last import stopped before the end, because the vault locked or you left the import screen. ${n(imported)} of ${plural(planned, 'entry', 'entries')} imported.`,
  openImport: 'Open the import screen',
  dismiss: 'Dismiss',
} as const

export function formatLabel(format: 'chrome' | 'firefox'): string {
  return format === 'chrome' ? IMPORT_MESSAGES.formatChrome : IMPORT_MESSAGES.formatFirefox
}
